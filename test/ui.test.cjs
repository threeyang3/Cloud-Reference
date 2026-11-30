'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module');
// Minimal DOM contract double. This is not an Obsidian/native GUI test.
class Element{
  constructor(tag,doc){this.tag=tag;this.ownerDocument=doc;this.children=[];this.attrs={};this.handlers={};this.value='';this.classList={add(){}};this.isConnected=true;}
  appendChild(e){e.parent=this;this.children.push(e);if(this.tag==='select'&&this.children.length===1)this.value=e.attrs.value||'';}
  setAttribute(k,v){this.attrs[k]=String(v);if(k==='value')this.value=String(v);}
  replaceChildren(){this.children=[];}
  addEventListener(k,fn){(this.handlers[k]??=[]).push(fn);}
  focus(){}
  querySelectorAll(selector){return this.children.flatMap(e=>[...(selector==='[aria-pressed]'&&e.attrs['aria-pressed']!==undefined?[e]:[]),...e.querySelectorAll(selector)]);}
}
const doc={createElement:tag=>new Element(tag,doc)};
class Modal{constructor(){this.contentEl=new Element('div',doc);}close(){this.onClose();}open(){this.onOpen();}}
class PluginSettingTab { constructor() { this.containerEl = doc.createElement('div'); } }
class Setting {
  setName() { return this; }
  setDesc() { return this; }
  addButton() { return this; }
  addToggle() { return this; }
}
let Picker, AuthModal, SettingsTab;
const original=Module._load;
try{Module._load=function(id,...args){return id==='obsidian'?{Modal,PluginSettingTab,Setting,Notice:class{}}:original.call(this,id,...args);};({Picker, AuthModal, SettingsTab}=require('../src/ui.cjs'));}finally{Module._load=original;}
const root={provider:'baidu',accountId:'123',fileId:'0',kind:'folder',name:'我的网盘',path:'/'};
const file={...root,fileId:'2',kind:'file',name:'x.pdf',path:'/x.pdf',size:20};
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(){const plugin={app:{},modals:new Set(),credentials:{accounts:async()=>[{accountId:'123',label:'Baidu'}]},service:{browse:async f=>({folder:f,items:[file],nextOffset:null}),search:async f=>({folder:f,items:[file],nextOffset:null})},menu(){}};let result;const p=new Picker(plugin,{},r=>result=r);return {plugin,p,result:()=>result};}
test('picker displays only requested page and closes with selected identity',async()=>{const {p,plugin,result}=fixture();await p.render();assert.equal(p.items.length,1);assert.equal(p.list.children.length,1);p.finish(file);assert.equal(result().fileId,'2');assert.equal(plugin.modals.size,0);assert.equal(p.life.signal.aborted,true);});
test('older search completion cannot replace newer results',async()=>{const {p,plugin}=fixture();await p.render();const pending=[];plugin.service.search=(folder,q)=>new Promise(resolve=>pending.push({q,resolve}));p.query.value='old';const old=p.reload();p.query.value='new';const current=p.reload();pending[1].resolve({folder:root,items:[{...file,name:'new.pdf'}],nextOffset:null});await current;pending[0].resolve({folder:root,items:[{...file,name:'old.pdf'}],nextOffset:null});await old;assert.equal(p.items[0].name,'new.pdf');p.close();});
test('failed navigation clears old selectable items and directory selection',async()=>{const {p,plugin}=fixture();await p.render();plugin.service.browse=async()=>{throw Error('fail');};await p.reload();p.renderRows();assert.equal(p.items.length,0);assert.equal(p.choose.disabled,true);assert.equal(p.selectFolder.disabled,true);p.close();});
test('closing picker cancels request and discards late result',async()=>{const {p,plugin,result}=fixture();await p.render();let release,signal;plugin.service.browse=(f,options)=>{signal=options.signal;return new Promise(r=>release=r);};const q=p.reload();await tick();p.close();assert.equal(signal.aborted,true);release({folder:root,items:[file],nextOffset:null});await q;assert.equal(result(),null);assert.equal(p.items.length,0);});

test('typing invalidates the previously verified folder before debounce fires',async()=>{
  const {p}=fixture();await p.render();assert.equal(p.selectFolder.disabled,false);
  p.query.value='new';for(const fn of p.query.handlers.input)fn();assert.equal(p.selectFolder.disabled,true);assert.equal(p.verifiedFolder,null);p.close();
});
test('search pagination forwards offset rather than requesting page one again',async()=>{
  const {p,plugin}=fixture();await p.render();let seen;
  plugin.service.search=async(folder,q,options)=>{seen=options.offset;return {folder,items:[file],nextOffset:100};};
  p.query.value='x';await p.reload(50);assert.equal(seen,50);assert.equal(p.pageOffset,50);assert.equal(p.previous.disabled,false);p.close();
});
test('duplicate server pages stop pagination instead of looping indefinitely',async()=>{
  const {p,plugin}=fixture();plugin.service.browse=async folder=>({folder,items:[file],nextOffset:50});await p.render();await p.reload(50);
  assert.equal(p.next.disabled,true);assert.equal(p.nextOffset,null);assert.match(p.status.textContent,/重复/);p.close();
});
test('cached callback from an old row cannot select a resource after navigation',async()=>{
  const {p}=fixture();await p.render();const old=p.rowButtons[0];await p.reload(0);
  for(const fn of old.handlers.click)fn();await tick();assert.equal(p.selected,null);p.close();
});
test('size filters operate only on current results without new requests',async()=>{
  const {p,plugin}=fixture();let calls=0;plugin.service.browse=async f=>{calls++;return {folder:f,items:[file],nextOffset:null};};await p.render();
  p.max.value='0';p.renderRows();assert.equal(p.rowButtons.length,0);assert.equal(calls,1);p.close();
});
test('closing repeated picker instances leaves no modal registrations',async()=>{
  const {plugin}=fixture();plugin.modals.clear();for(let i=0;i<100;i++){const p=new Picker(plugin,{},()=>{});await p.render();p.close();}assert.equal(plugin.modals.size,0);
});

test('obtained credentials survive a transient account verification error without refreshing twice',async()=>{
  let acquired=0,verified=0;const plugin={app:{},modals:new Set(),provider:{verify:async()=>{if(++verified===1)throw Error('network');return {accountId:'1',label:'Fixture'};}}};
  const modal=new AuthModal(plugin);modal.onOpen();await modal.obtain(async()=>{acquired++;return {accessToken:'a',refreshToken:'r',expiresAt:null};});
  assert.equal(modal.retry.disabled,false);assert.equal(modal.save.disabled,true);await modal.verifyCandidate();
  assert.equal(modal.save.disabled,false);assert.equal(acquired,1);assert.equal(verified,2);modal.close();assert.equal(modal.candidate,null);
});
test('closing authorization during verification never enables saving a late result',async()=>{
  let release;const plugin={app:{},modals:new Set(),provider:{verify:()=>new Promise(r=>release=r)}};
  const modal=new AuthModal(plugin);modal.onOpen();const pending=modal.obtain(async()=>({accessToken:'a',refreshToken:'r',expiresAt:null}));await tick();modal.close();
  release({accountId:'1',label:'Fixture'});await pending;assert.equal(modal.candidate,null);assert.equal(plugin.modals.size,0);
});

test('targeted reauthorization discards a different account and retains the selected storage mode', async () => {
  const installs = [];
  const invalidated = [];
  let verifiedAccountId = '2';
  const plugin = {app: {}, modals: new Set(),
    provider: {verify: async () => ({accountId: verifiedAccountId, label: 'Fixture'})},
    credentials: {install: async (identity, _pair, _profile, persistent) => installs.push([identity.accountId, persistent])},
    service: {invalidateAccount: id => invalidated.push(id)}};
  const pair = {accessToken: 'a', refreshToken: 'r', expiresAt: null};
  const modal = new AuthModal(plugin, {account: {accountId: '1', label: 'Fixture', persistent: true}});
  modal.open();
  await modal.obtain(async () => pair);
  assert.equal(modal.save.disabled, true);
  assert.equal(modal.candidate, null);
  assert.deepEqual(invalidated, []);
  assert.match(modal.status.textContent, /其他账号/);
  verifiedAccountId = '1';
  await modal.obtain(async () => pair);
  assert.equal(modal.save.disabled, false);
  modal.save.handlers.click[0]();
  await tick();
  assert.deepEqual(installs, [['1', true]]);
  assert.deepEqual(invalidated, ['1']);
  assert.equal(plugin.modals.size, 0);
});

function descendants(root) { return root.children.flatMap(child => [child, ...descendants(child)]); }
function findText(root, text) { return descendants(root).find(node => node.textContent === text); }
function settingsFixture() {
  const calls = [];
  const plugin = {app: {}, manifest: {version: 'test'},
    settings: {dynamicNames: true, openers: Object.create(null)},
    storage: {invalidCount: 0}, service: {openers: new Map()},
    diagnostics: () => ({network: {requests: 0}, metadata: {entries: 0}, visibleNames: {queued: 0}}),
    saveData: async data => { calls.push(data); },
    credentials: {
      accountDetails: async () => [{accountId: '1', label: 'Fixture account', persistent: false, status: 'connected'}],
      use: async (_id, verify) => verify('fixture-token')
    },
    operation: (signal, action) => action(signal),
    provider: {verify: async () => { calls.push('verify'); return {accountId: '1'}; }}
  };
  const tab = new SettingsTab(plugin);
  return {tab, plugin, calls, container: tab.containerEl};
}

test('settings invalidates only the successfully removed account', async () => {
  const {tab, plugin, container} = settingsFixture();
  plugin.modals = new Set();
  const selected = '9223372036854775807';
  let ids = ['123', selected];
  plugin.credentials.accountDetails = async () => ids.map(accountId =>
    ({accountId, label: 'Fixture', status: 'connected'}));
  const invalidated = [];
  plugin.service.invalidateAccount = id => invalidated.push(id);
  plugin.credentials.remove = async () => { throw Error('fixture write failure'); };
  tab.display(); await tick();
  descendants(container).filter(node => node.textContent === '移除凭据')[1].handlers.click[0]();
  await tick();
  const [modal] = plugin.modals;
  const confirm = findText(modal.contentEl, '确认移除');
  confirm.handlers.click[0](); await tick();
  assert.deepEqual(invalidated, []);
  assert.equal(plugin.modals.size, 1);
  plugin.credentials.remove = async id => { ids = ids.filter(item => item !== id); };
  confirm.handlers.click[0](); await tick();
  assert.deepEqual(ids, ['123']);
  assert.deepEqual(invalidated, [selected]);
  assert.equal(plugin.modals.size, 0);
  tab.hide();
});

test('settings reads authorization locally and verifies root access only when asked', async () => {
  const {tab, calls, container} = settingsFixture();
  tab.display();
  await tick();
  assert.deepEqual(calls, []);
  assert.ok(findText(container, 'Fixture account'));
  assert.ok(findText(container, '已有授权'));
  assert.ok(findText(container, '仅本次会话'));
  findText(container, '验证连接').handlers.click[0]();
  await tick();
  assert.deepEqual(calls, ['verify']);
  assert.ok(findText(container, '连接正常'));
  tab.hide();
});

test('settings verification passes the active account lifetime to the provider', async () => {
  const {tab, plugin, container} = settingsFixture();
  const account = new AbortController();
  let active;
  plugin.credentials.use = async (_id, check, view) => {
    assert.notEqual(view, account.signal);
    return check('fixture', account.signal);
  };
  plugin.provider.verify = async (_token, signal) => {
    active = signal;
    return {accountId: '1'};
  };
  tab.display();
  await tick();
  findText(container, '验证连接').handlers.click[0]();
  await tick();
  assert.equal(active, account.signal);
  tab.hide();
});

test('settings browse stays in Obsidian and offers the native opener on macOS', async () => {
  const {tab, plugin, calls, container} = settingsFixture();
  plugin.browseFolder = async ref => calls.push([ref.kind, ref.accountId, ref.path]);
  tab.display();
  await tick();

  findText(container, '浏览网盘').handlers.click[0]();
  await tick();
  assert.deepEqual(calls, [['folder', '1', '/']]);

  const form = descendants(container).find(node => node.tag === 'form');
  const choices = descendants(form).find(node => node.tag === 'select');
  const openerIds = choices.children.map(option => option.value);
  const mac = process.platform === 'darwin';
  assert.deepEqual(openerIds, mac ? ['baidu-client', 'web'] : ['web']);
  assert.equal(choices.value, mac ? 'baidu-client' : 'web');
  tab.hide();
});

test('settings displays a missing opener and changes its rule only after saving succeeds', async () => {
  const {tab, plugin, container} = settingsFixture();
  plugin.settings.openers.pdf = 'fixture-missing';
  tab.display();
  await tick();
  assert.ok(findText(container, '未注册（fixture-missing）'));
  findText(container, '编辑').handlers.click[0]();
  await tick();
  const form = descendants(container).find(node => node.tag === 'form');
  const choices = descendants(form).find(node => node.tag === 'select');
  const submit = form.handlers.submit[0];
  choices.value = 'web';
  const save = plugin.saveData;
  plugin.saveData = async () => { throw Error('fixture save failure'); };
  await submit({preventDefault() {}});
  assert.equal(plugin.settings.openers.pdf, 'fixture-missing');
  plugin.saveData = save;
  await submit({preventDefault() {}});
  assert.equal(plugin.settings.openers.pdf, 'web');
  assert.ok(findText(container, '已保存规则。'));
  tab.hide();
});

function preferenceControl(container, key) {
  return descendants(container).find(node => node.attrs.id === 'cr-pref-' + key);
}

function changeChoice(select, value) {
  select.value = value;
  return select.handlers.change[0]();
}

test('settings preserves account identity for duplicate labels and recovers an unavailable preference', async () => {
  const {tab, plugin, container, calls} = settingsFixture();
  const accounts = ['123', '9223372036854775807'].map(accountId =>
    ({accountId, label: 'Fixture', persistent: false, status: 'connected'}));
  plugin.credentials.accountDetails = async () => accounts;
  tab.display();
  await tick();
  let select = preferenceControl(container, 'defaultAccountId');
  assert.deepEqual(select.children.map(option => option.value), ['', ...accounts.map(account => account.accountId)]);
  assert.notEqual(select.children[1].textContent, select.children[2].textContent);
  await changeChoice(select, accounts[1].accountId);
  assert.equal(calls[0].defaultAccountId, '9223372036854775807');
  accounts.pop();
  findText(container, '刷新状态').handlers.click[0]();
  await tick();
  select = preferenceControl(container, 'defaultAccountId');
  assert.equal(select.value, '9223372036854775807');
  assert.equal(select.children.at(-1).disabled, true);
  await changeChoice(select, '');
  assert.equal(plugin.settings.defaultAccountId, null);
  tab.hide();
});

test('settings restores a failed preference and serializes other choices with a pending write', async () => {
  const {tab, plugin, container} = settingsFixture();
  let rejectFirst;
  const writes = [];
  plugin.saveData = data => {
    writes.push(data);
    if (writes.length === 1) return new Promise((_resolve, reject) => { rejectFirst = reject; });
  };
  tab.display();
  const search = preferenceControl(container, 'searchMode');
  const file = preferenceControl(container, 'fileOpenMode');
  const searchSave = changeChoice(search, 'enter');
  const fileSave = changeChoice(file, 'web');
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(search.parent.attrs['aria-busy'], 'true');
  assert.ok(!search.disabled);
  rejectFirst(Error('fixture write failure'));
  await Promise.all([searchSave, fileSave]);
  assert.equal(search.value, 'auto');
  assert.equal(search.parent.attrs['aria-busy'], 'false');
  assert.equal(writes[1].searchMode, undefined);
  assert.equal(plugin.settings.fileOpenMode, 'web');
  tab.hide();
});

test('settings keeps simultaneous rule deletions and reopens with the final persisted preferences', async () => {
  const {tab, plugin, container} = settingsFixture();
  Object.assign(plugin.settings.openers, {txt: 'web', pdf: 'web'});
  let finishWrite;
  const writes = [];
  plugin.saveData = data => {
    writes.push(data);
    if (writes.length === 1) return new Promise(resolve => { finishWrite = resolve; });
  };
  tab.display();
  for (const node of descendants(container).filter(node => node.textContent === '删除')) node.handlers.click[0]();
  await tick();
  const saving = changeChoice(preferenceControl(container, 'folderOpenMode'), 'browse');
  tab.hide();
  tab.display();
  finishWrite();
  await saving;
  await tick();
  assert.deepEqual(Object.keys(writes[0].openers), ['txt']);
  assert.deepEqual(Object.keys(writes[1].openers), []);
  assert.equal(writes[2].folderOpenMode, 'browse');
  assert.equal(preferenceControl(container, 'folderOpenMode').value, 'browse');
  tab.hide();
});

test('settings explains a synced native opener preference on a platform without native support', async () => {
  const {tab, plugin, container} = settingsFixture();
  plugin.supportsBaiduClient = () => false;
  plugin.settings.fileOpenMode = 'baidu-client';
  tab.display();
  const file = preferenceControl(container, 'fileOpenMode');
  const folder = preferenceControl(container, 'folderOpenMode');
  assert.equal(file.value, 'baidu-client');
  assert.equal(file.children.find(child => child.value === 'baidu-client').disabled, true);
  assert.deepEqual(folder.children.map(child => child.value), ['auto', 'browse', 'web']);
  await changeChoice(file, 'auto');
  assert.equal(plugin.settings.fileOpenMode, 'auto');
  tab.hide();
});

test('account list refresh waits for an account preference queued behind an unrelated write', async () => {
  const {tab, plugin, container} = settingsFixture();
  plugin.credentials.accountDetails = async () =>
    ['123', '456'].map(accountId => ({accountId, label: 'Fixture', status: 'connected'}));
  const pending = [];
  plugin.saveData = () => new Promise(resolve => pending.push(resolve));
  tab.display();
  await tick();
  const search = changeChoice(preferenceControl(container, 'searchMode'), 'enter');
  findText(container, '刷新状态').handlers.click[0]();
  await tick();
  const account = changeChoice(preferenceControl(container, 'defaultAccountId'), '456');
  pending.shift()();
  await search;
  await tick();
  pending.shift()();
  await account;
  await tick();
  assert.equal(preferenceControl(container, 'defaultAccountId').value, '456');
  assert.equal(plugin.settings.defaultAccountId, '456');
  tab.hide();
});

test('a rejected save never rolls back a later choice on the same keyboard-accessible control', async () => {
  const {tab, plugin, container} = settingsFixture();
  const pending = [];
  plugin.saveData = () => new Promise((resolve, reject) => pending.push({resolve, reject}));
  tab.display();
  const folder = preferenceControl(container, 'folderOpenMode');
  const first = changeChoice(folder, 'web');
  const last = changeChoice(folder, 'browse');
  await tick();
  pending.shift().reject(Error('fixture temporary failure'));
  await first;
  await tick();
  assert.equal(folder.value, 'browse');
  pending.shift().resolve();
  await last;
  assert.equal(folder.value, plugin.settings.folderOpenMode);
  assert.equal(folder.parent.attrs['aria-busy'], 'false');
  assert.ok(descendants(container).some(node => node.tag === 'label' && node.attrs.for === folder.attrs.id));
  assert.ok(descendants(container).some(node => node.attrs.id === folder.attrs['aria-describedby']));
  tab.hide();
});

test('completing a rule save leaves a newer draft in the form intact', async () => {
  const {tab, plugin, container} = settingsFixture();
  let finish;
  plugin.saveData = () => new Promise(resolve => { finish = resolve; });
  tab.display();
  const form = descendants(container).find(node => node.tag === 'form');
  const extension = descendants(form).find(node => node.tag === 'input');
  extension.value = 'pdf';
  const saving = form.handlers.submit[0]({preventDefault() {}});
  await tick();
  extension.value = 'txt';
  extension.handlers.input[0]();
  finish();
  await saving;
  assert.ok(Object.hasOwn(plugin.settings.openers, 'pdf'));
  assert.equal(extension.value, 'txt');
  tab.hide();
});

test('refreshing diagnostics exposes cache hit, coalescing and current queue counts without requesting the cloud', async () => {
  const {tab, plugin, container, calls} = settingsFixture();
  let hits = 0;
  plugin.diagnostics = () => ({network: {requests: 6, active: 2, queued: 1}, visibleNames: {queued: 8},
    metadata: {entries: 48, hits, merged: 11, pending: 3}});
  tab.display();
  hits = 22;
  findText(container, '刷新计数').handlers.click[0]();
  await tick();
  for (const [label, value] of [['缓存命中', '22'], ['合并查询', '11'], ['正在查询元数据', '3'], ['等待网络请求', '1']]) {
    assert.equal(findText(container, label).parent.children[1].textContent, value);
  }
  assert.equal(calls.length, 0);
  tab.hide();
});

test('cache policy applies to the service only after saving, and clearing stored entries leaves active queries alone', async () => {
  const {tab, plugin, container} = settingsFixture();
  const actions = [];
  let entries = 8;
  plugin.diagnostics = () => ({
    network: {requests: 9}, metadata: {entries, pending: 2, merged: 3, hits: 4}, visibleNames: {queued: 0}
  });
  plugin.service.cache = {clearStored() { actions.push('clearStored'); entries = 0; }};
  plugin.service.setMetadataCacheMode = mode => { actions.push(mode); entries = 0; };
  plugin.saveData = async () => { throw Error('fixture unavailable'); };
  tab.display();
  const cache = preferenceControl(container, 'metadataCacheMode');
  assert.deepEqual(cache.children.map(option => option.value), ['standard', 'short', 'off']);
  assert.equal(cache.value, 'standard');
  await changeChoice(cache, 'off');
  assert.deepEqual(actions, []);
  assert.equal(cache.value, 'standard');
  plugin.saveData = async () => {};
  await changeChoice(cache, 'short');
  assert.equal(plugin.settings.metadataCacheMode, 'short');
  assert.deepEqual(actions, ['short']);
  const metric = label => findText(container, label).parent.children[1].textContent;
  assert.equal(metric('已缓存条目'), '0');
  entries = 6;
  findText(container, '清空已缓存条目').handlers.click[0]();
  await tick();
  assert.deepEqual(actions, ['short', 'clearStored']);
  assert.equal(metric('已缓存条目'), '0');
  assert.equal(metric('正在查询元数据'), '2');
  assert.equal(metric('缓存命中'), '4');
  tab.hide();
});

test('opening a picker honors explicit folder, then available preferred account, then first account', async () => {
  const {plugin, p} = fixture(); p.close();
  plugin.credentials.accounts = async () => [{accountId: '123', label: 'A'}, {accountId: '456', label: 'B'}];
  plugin.settings = {defaultAccountId: '456'};
  for (const [start, preferred, expected] of [[undefined, '456', '456'], [root, '456', '123'], [undefined, '789', '123']]) {
    plugin.settings.defaultAccountId = preferred;
    const picker = new Picker(plugin, {folder: start}, () => {});
    await picker.render(); assert.equal(picker.folder.accountId, expected); picker.close();
  }
});

test('manual search waits for Enter and an IME confirmation does not dispatch a partial keyword', async t => {
  const {plugin, p} = fixture();
  t.mock.timers.enable({apis: ['setTimeout']});
  plugin.settings = {searchMode: 'enter'};
  const searched = [];
  plugin.service.search = async (folder, query) => { searched.push(query); return {folder, items: [file], nextOffset: null}; };
  await p.render();
  const send = (type, event = {}) => p.query.handlers[type].forEach(handler => handler(event));
  send('compositionstart'); p.query.value = 'zhong'; send('input');
  t.mock.timers.tick(500); send('keydown', {key: 'Enter', isComposing: true});
  p.query.value = '中文'; send('compositionend'); send('input');
  t.mock.timers.tick(500); await tick(); assert.deepEqual(searched, []);
  send('keydown', {key: 'Enter', preventDefault() {}}); await tick();
  assert.deepEqual(searched, ['中文']); p.close();
});

test('automatic search debounces the final composition and Back restores the originating results page', async t => {
  const {plugin, p} = fixture();
  t.mock.timers.enable({apis: ['setTimeout']});
  const folder = {...root, fileId: '18', path: '/folder', name: 'folder'};
  const searches = [];
  plugin.service.search = async (f, q, {offset}) => { searches.push([q, offset]); return {folder: f, items: [folder], nextOffset: null}; };
  await p.render();
  p.query.handlers.compositionstart[0](); p.query.value = 'zi'; p.query.handlers.input[0]();
  t.mock.timers.tick(900); await tick(); assert.equal(searches.length, 0);
  p.query.value = '资料'; p.query.handlers.compositionend[0](); p.query.handlers.input[0]();
  t.mock.timers.tick(400); await tick(); assert.deepEqual(searches, [['资料', 0]]);
  await p.reload(50); await p.enter(folder);
  p.back.handlers.click[0](); await tick();
  assert.equal(p.pageOffset, 50); assert.equal(p.query.value, '资料'); assert.equal(p.folder.fileId, '0');
  assert.deepEqual(searches.at(-1), ['资料', 50]); p.close();
});

test('filtering out a result invalidates both its queued selection and its keyboard shortcut', async () => {
  const {p, result} = fixture(); await p.render();
  const old = p.rowButtons[0];
  old.handlers.click[0]();
  p.filter.value = 'folder'; p.renderRows(); await tick();
  old.handlers.keydown[0]({key: 'Enter', preventDefault() {}});
  assert.equal(p.selected, null); assert.equal(p.choose.disabled, true); assert.equal(result(), undefined);
  p.close();
});

test('finishing the initial directory request leaves keyboard focus where the user moved it', async t => {
  const {p, plugin} = fixture();
  let active, complete;
  t.mock.method(Element.prototype, 'focus', function() { active = this; });
  plugin.service.browse = folder => new Promise(resolve => { complete = () => resolve({folder, items: [], nextOffset: null}); });
  const loading = p.render(); await tick(); assert.equal(active, p.query);
  p.filter.focus(); complete(); await loading;
  assert.equal(active, p.filter); p.close();
});
