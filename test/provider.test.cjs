'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {BaiduProvider}=require('../src/baidu.cjs');const {CloudService}=require('../src/service.cjs');
const folder={provider:'baidu',accountId:'123',fileId:'100',kind:'folder',path:'/a',name:'a'};
const entry=(id,path,isdir=0)=>({fs_id:id,path,server_filename:path.split('/').pop(),isdir,size:100,server_mtime:10});
function provider(responses){const calls=[];const p=new BaiduProvider({json:async(u,o)=>{calls.push({u,o});return responses.shift();}},{use:async(id,fn)=>fn('secret')});return {p,calls};}
test('stat uses stable ID and returns new name/path after move',async()=>{const {p,calls}=provider([{errno:0,list:[entry('100','/new/a',1)]}]);const result=await p.stat(folder);assert.equal(result.path,'/new/a');assert.equal(calls[0].u.searchParams.get('fsids'),'[100]');assert.equal(calls[0].u.searchParams.get('dlink'),'0');});
test('file and folder identity mismatch is rejected',async()=>{for(const item of [entry('101','/a',1),entry('100','/a',0)]){const {p}=provider([{errno:0,list:[item]}]);await assert.rejects(p.stat(folder),e=>e.code==='identity');}});
test('missing folder is not resolved by reusing stale path',async()=>{const {p,calls}=provider([{errno:0,list:[]}]);await assert.rejects(p.stat(folder),e=>e.code==='not-found');assert.equal(calls.length,1);});
test('list is bounded and pagination advances by server limit',async()=>{const {p}=provider([{errno:0,list:Array.from({length:50},(_,i)=>entry(String(i+1),'/a/'+i))}]);const result=await p.list(folder);assert.equal(result.items.length,50);assert.equal(result.nextOffset,50);});
test('list rejects items outside requested folder',async()=>{const {p}=provider([{errno:0,list:[entry('1','/ab/x')]}]);await assert.rejects(p.list(folder),e=>e.code==='identity');});
test('search uses official paginated filename API; client enforces subtree',async()=>{
  const {p,calls}=provider([{errno:0,has_more:1,list:[entry('1','/a/sub/one'),entry('2','/ab/no'),entry('1','/a/sub/one')]}]);
  const result=await p.search(folder,'one',{offset:50});
  assert.equal(result.items.length,1);assert.equal(result.nextOffset,100);
  assert.equal(calls[0].u.pathname,'/rest/2.0/xpan/file');
  for(const [key,value] of Object.entries({method:'search',dir:'/a',recursion:'1',key:'one',page:'2',num:'50'}))assert.equal(calls[0].u.searchParams.get(key),value);
  assert.equal(calls[0].o.body,undefined);assert.equal(result.scopeFiltered,true);
});
test('search denial does not fall back to recursive crawling',async()=>{const {p,calls}=provider([{error_no:403}]);await assert.rejects(p.search(folder,'x'));assert.equal(calls.length,1);});
test('API errors cannot masquerade as empty directories',async()=>{for(const raw of [{error:'bad'},{errno:0},{errno:0,list:null}]){const {p}=provider([raw]);await assert.rejects(p.list(folder));}});
test('service opens only an explicitly registered compatible opener',async()=>{let payload;const s=new CloudService({stat:async r=>({...r,accessToken:'must-not-leak'})});const remove=s.registerOpener({id:'reader',canOpen:()=>true,open:async r=>{payload=r;}});await s.openWith('reader',folder);assert.equal(payload.accessToken,undefined);remove();await assert.rejects(s.openWith('reader',folder));s.close();});
test('constructor performs no network requests or scans',()=>{const {p,calls}=provider([]);const s=new CloudService(p);assert.equal(calls.length,0);assert.equal(s.cache.values.size,0);s.close();});

test('search validates keyword and pagination before any network request',async()=>{
  const {p,calls}=provider([]);for(const q of ['', 'a'.repeat(31)])await assert.rejects(p.search(folder,q));
  for(const offset of [-1,1,NaN,1000050])await assert.rejects(p.search(folder,'x',{offset}));assert.equal(calls.length,0);
});
test('search response size and continuation field are validated',async()=>{
  for(const raw of [{errno:0,list:Array.from({length:51},(_,i)=>entry(String(i+1),'/a/'+i))},{errno:0,list:[],has_more:'yes'}]){
    const {p}=provider([raw]);await assert.rejects(p.search(folder,'x'),e=>e.code==='protocol');
  }
});
test('disabled opener cannot run after a pending resource resolution',async()=>{
  let release,called=false;const s=new CloudService({stat:()=>new Promise(r=>release=r)});
  const remove=s.registerOpener({id:'reader',canOpen:()=>true,open:()=>{called=true;}}),p=s.openWith('reader',folder);
  await new Promise(r=>setImmediate(r));remove();release(folder);await assert.rejects(p);assert.equal(called,false);s.close();
});
test('the built-in opener names are reserved and disposal blocks registration',()=>{
  const s=new CloudService({});
  for (const id of ['web', 'baidu-client']) assert.throws(()=>s.registerOpener({id,canOpen:()=>true,open(){}}));
  s.close();assert.throws(()=>s.registerOpener({id:'reader',canOpen:()=>true,open(){}}));
});
test('per-item missing metadata is reported as not-found before shape validation',async()=>{
  const {p}=provider([{errno:0,list:[{fs_id:'100',errno:-9}]}]);await assert.rejects(p.stat(folder),e=>e.code==='not-found');
});
test('empty search page cannot promise unbounded continuation',async()=>{
  const {p}=provider([{errno:0,list:[],has_more:1}]);await assert.rejects(p.search(folder,'x'),e=>e.code==='protocol');
});

for (const method of ['browse', 'search']) {
  test(`${method} warms names from validated entries; opening still resolves the latest identity`, async () => {
    const {p, calls} = provider([
      {errno: 0, list: [entry('100', '/a', 1)]},
      {errno: 0, list: [entry('200', '/a/before.pdf')]},
      {errno: 0, list: [entry('200', '/moved/after.pdf')]},
    ]);
    const service = new CloudService(p);
    try {
      const page = method === 'browse' ? await service.browse(folder) : await service.search(folder, 'before');
      const item = {...page.items[0]};
      page.items[0].name = 'consumer edit';
      const cached = await service.resolve(item);
      assert.equal(cached.name, 'before.pdf');
      assert.equal(calls.length, 2);
      let opened;
      service.registerOpener({id: 'fixture', canOpen: () => true, open: ref => { opened = ref; }});
      await service.openWith('fixture', item);
      assert.equal(opened.path, '/moved/after.pdf');
      assert.equal(calls.length, 3);
    } finally { service.close(); }
  });
}

test('invalid public browse/search arguments cause zero provider requests', async () => {
  const {p, calls} = provider([]);
  const service = new CloudService(p);
  try {
    const file = {...folder, kind:'file'};
    for (const request of [
      () => service.search(folder, ' '), () => service.search(folder, 'x', {offset: 2}),
      () => service.browse(folder, {offset: -1}), () => service.search(file, 'x'), () => service.browse(file),
    ]) await assert.rejects(request(), error => error.code === 'invalid');
    assert.equal(calls.length, 0);
  } finally { service.close(); }
});

test('a late page cannot restore stale metadata after a fresh file lookup failed', async () => {
  const file = {...folder, fileId: '200', kind: 'file', path: '/a/deleted', name: 'deleted'};
  let release, metadataRequests = 0;
  const service = new CloudService({
    stat: async ref => {
      if (ref.kind === 'folder') return ref;
      metadataRequests++;
      throw new Error('removed');
    },
    list: () => new Promise(resolve => { release = resolve; }),
  });
  try {
    const page = service.browse(folder);
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(service.resolve(file, {fresh: true}), /removed/);
    release({items: [file], nextOffset: null});
    await page;
    await assert.rejects(service.resolve(file), /removed/);
    assert.equal(metadataRequests, 2);
  } finally { service.close(); }
});

test('a cancelled or invalidated directory page cannot deliver or cache late items', async () => {
  for (const cancel of ['signal', 'clear', 'close']) {
    const controller = new AbortController();
    let release;
    const service = new CloudService({
      stat: async ref => ref,
      list: () => new Promise(resolve => { release = resolve; }),
    });
    try {
      const page = service.browse(folder, {signal: controller.signal});
      await new Promise(resolve => setImmediate(resolve));
      if (cancel === 'signal') controller.abort();
      if (cancel === 'clear') service.cache.clear();
      if (cancel === 'close') service.close();
      const file = {...folder, fileId: '200', kind: 'file', path: '/a/file'};
      release({items: [file], nextOffset: null});
      await assert.rejects(page, error => error.code === 'cancelled');
      assert.equal(service.cache.values.has('baidu:' + folder.accountId + ':file:200'), false);
    } finally { service.close(); }
  }
});

test('an older in-flight file lookup that reports deletion wins over a concurrent listing', async () => {
  const file = {...folder, fileId:'200', kind:'file', name:'removed', path:'/a/removed'};
  let refuseFile, releasePage;
  const service = new CloudService({
    stat: ref => ref.kind === 'folder' ? ref : new Promise((_resolve, reject) => { refuseFile = reject; }),
    list: () => new Promise(resolve => { releasePage = resolve; }),
  });
  try {
    const reading = assert.rejects(service.resolve(file, {fresh:true}), /removed/);
    const listing = service.browse(folder);
    await new Promise(resolve => setImmediate(resolve));
    refuseFile(new Error('removed'));
    await reading;
    releasePage({items:[file], nextOffset:null});
    await listing;
    assert.equal(service.cache.values.has('baidu:' + file.accountId + ':file:200'), false);
  } finally { service.close(); }
});

test('refreshing a directory updates a cached listing after a file rename', async () => {
  const before = {...folder, kind: 'file', fileId: '200', name: 'before.pdf', path: '/a/before.pdf'};
  const after = {...before, name: 'after.pdf', path: '/a/after.pdf'};
  let listed = before;
  const service = new CloudService({
    stat: async ref => { assert.equal(ref.kind, 'folder'); return ref; },
    list: async () => ({items: [listed], nextOffset: null})
  });
  try {
    await service.browse(folder);
    assert.equal((await service.resolve(before)).name, before.name);
    listed = after;
    await service.browse(folder);
    assert.equal((await service.resolve(before)).path, after.path);
  } finally { service.close(); }
});

test('overlapping directory and search snapshots retain the newer page when it returns first', async () => {
  const before = {...folder, kind: 'file', fileId: '200', name: 'before.pdf', path: '/a/before.pdf'};
  const after = {...before, name: 'after.pdf', path: '/a/after.pdf'};
  let releaseList, releaseSearch;
  const service = new CloudService({
    stat: async ref => { assert.equal(ref.kind, 'folder'); return ref; },
    list: () => new Promise(resolve => { releaseList = resolve; }),
    search: () => new Promise(resolve => { releaseSearch = resolve; })
  });
  try {
    // Starting both operations together also shares the directory ID lookup.
    const oldPage = service.browse(folder), newPage = service.search(folder, 'after');
    await new Promise(resolve => setImmediate(resolve));
    releaseSearch({items: [after], nextOffset: null});
    await newPage;
    releaseList({items: [before], nextOffset: null});
    await oldPage;
    assert.equal((await service.resolve(before)).path, after.path);
  } finally { service.close(); }
});

test('an ID lookup completed during a directory request takes priority over the late list response', async () => {
  const before = {...folder, kind: 'file', fileId: '200', name: 'before.pdf', path: '/a/before.pdf'};
  const after = {...before, name: 'after.pdf', path: '/moved/after.pdf'};
  let releaseList, fileQueries = 0;
  const service = new CloudService({
    stat: async ref => {
      if (ref.kind === 'folder') return ref;
      fileQueries++;
      return after;
    },
    list: () => new Promise(resolve => { releaseList = resolve; })
  });
  try {
    const page = service.browse(folder);
    await new Promise(resolve => setImmediate(resolve));
    await service.resolve(before);
    releaseList({items: [before], nextOffset: null});
    await page;
    assert.equal((await service.resolve(before)).path, after.path);
    assert.equal(fileQueries, 1);
  } finally { service.close(); }
});

test('opening an unrelated file while refreshing a listing preserves new and renamed entries', async () => {
  const first = {...folder, kind: 'file', fileId: '200', name: 'old.pdf', path: '/a/old.pdf'};
  const renamed = {...first, name: 'new.pdf', path: '/a/new.pdf'};
  const added = {...first, fileId: '201', name: 'added.pdf', path: '/a/added.pdf'};
  const other = {...first, fileId: '202'};
  let listCalls = 0, finishPage;
  const stats = [];
  const service = new CloudService({
    stat: async ref => { stats.push(ref.fileId); return ref; },
    list: () => ++listCalls === 1 ? {items: [first]} : new Promise(resolve => { finishPage = resolve; }),
  });
  try {
    await service.browse(folder);
    const refreshed = service.browse(folder);
    await new Promise(setImmediate);
    await service.resolve(other, {fresh: true});
    finishPage({items: [renamed, added]});
    await refreshed;
    assert.equal((await service.resolve(first)).path, renamed.path);
    assert.equal((await service.resolve(added)).path, added.path);
    assert.deepEqual(stats, [folder.fileId, folder.fileId, other.fileId]);
  } finally { service.close(); }
});

test('account invalidation cancels only its metadata, pages and opens, and late results cannot refill them', async () => {
  const removed = {...folder, accountId: '12'};
  const other = {...folder, accountId: '123'};
  const cachedFile = {...removed, kind: 'file', fileId: '201', name: 'seed', path: '/a/seed'};
  const openingFile = {...cachedFile, fileId: '202'};
  const pageFile = {...cachedFile, fileId: '203'};
  const pageReplies = new Map(), metadataReplies = new Map(), opened = [];
  const service = new CloudService({
    stat: (ref, signal) => ref.fileId !== '202' ? ref : new Promise(resolve => {
      metadataReplies.set(ref.accountId, {signal, finish: () => resolve(ref)});
    }),
    list: async () => ({items: []}),
    search: (ref, _query, {signal}) => new Promise(resolve => {
      pageReplies.set(ref.accountId, {signal, finish: () => resolve({items: [{...pageFile, accountId: ref.accountId}]})});
    }),
  });
  try {
    service.registerOpener({id: 'fixture', canOpen: () => true, open: ref => opened.push(ref.accountId)});
    await service.resolve(cachedFile); await service.resolve({...cachedFile, accountId: other.accountId});
    const oldPage = assert.rejects(service.search(removed, 'fixture'), {code: 'cancelled'});
    const oldOpen = assert.rejects(service.openWith('fixture', openingFile), {code: 'cancelled'});
    const otherPage = service.search(other, 'fixture');
    const otherOpen = service.openWith('fixture', {...openingFile, accountId: other.accountId});
    await new Promise(setImmediate);
    service.invalidateAccount(removed.accountId);
    await Promise.all([oldPage, oldOpen]); // Ignore-abort provider still hasn't completed.
    for (const pending of [pageReplies, metadataReplies]) {
      assert.equal(pending.get(removed.accountId).signal.aborted, true);
      assert.equal(pending.get(other.accountId).signal.aborted, false);
      pending.get(removed.accountId).finish();
      pending.get(other.accountId).finish();
    }
    await Promise.all([otherPage, otherOpen]);
    assert.deepEqual(opened, [other.accountId]);
    for (const file of [cachedFile, openingFile, pageFile]) {
      assert.equal(service.cache.peek('baidu:12:file:' + file.fileId), undefined);
      assert.equal(service.cache.peek('baidu:123:file:' + file.fileId)?.accountId, other.accountId);
    }
    assert.equal(service.pages.size, 0);
    await service.browse(removed); // A new session with the same ID can start immediately.
  } finally { service.close(); }
});
