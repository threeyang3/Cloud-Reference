'use strict';
// Host/DOM contract doubles only; not evidence of a real Obsidian GUI run.
const test = require('node:test'), assert = require('node:assert/strict');
const Module = require('node:module'), os = require('node:os');
const {CloudService} = require('../src/service.cjs');
const {linkOf} = require('../src/reference.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const ref = {provider: 'baidu', accountId: '123', fileId: '456', kind: 'file', name: 'old.pdf', path: '/old.pdf'};
class Plugin {
  async loadData() { return {}; }
  addSettingTab() {}
  addCommand() {}
  registerEditorSuggest() {}
  registerMarkdownPostProcessor(fn) { this.processor = fn; }
  registerObsidianProtocolHandler() {}
}
class Child {
  constructor(element) { this.containerEl = element; }
  unload() { this.onunload?.(); }
}
let Main;
const nativeLoad = Module._load;
try {
  Module._load = function(id, ...args) {
    return id === 'obsidian' ? {Plugin, MarkdownRenderChild: Child, Modal: class {},
      PluginSettingTab: class {}, Setting: class {}, Notice: class {}, EditorSuggest: class {}, Menu: class {}} : nativeLoad.call(this, id, ...args);
  };
  Main = require('../src/main.cjs');
} finally { Module._load = nativeLoad; }
function fixture(t) {
  const events = [], plugin = new Main();
  plugin.app = {vault: {adapter: {getBasePath: () => os.tmpdir()}, configDir: '.obsidian'},
    workspace: {trigger(name) { events.push(name); }}};
  plugin.manifest = {id: 'cloud-reference', version: '0.2.2'};
  t.after(() => plugin.onunload());
  return {plugin, events};
}
function anchor(r = ref, label = r.name) {
  const attributes = new Map([['href', linkOf(r)], ['title', r.path]]), handlers = new Map(), classes = new Set();
  return {textContent: label, childElementCount: 0, isConnected: true, attributes, handlers, classes,
    get title() { return attributes.get('title') || ''; }, set title(value) { attributes.set('title', value); },
    getAttribute: key => attributes.has(key) ? attributes.get(key) : null,
    setAttribute: (key, value) => attributes.set(key, String(value)), removeAttribute: key => attributes.delete(key),
    classList: {add: value => classes.add(value), remove: value => classes.delete(value)},
    addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type).add(fn); },
    removeEventListener(type, fn) { handlers.get(type)?.delete(fn); },
    emit(type) { for (const fn of [...(handlers.get(type) || [])]) fn({preventDefault() {}, stopPropagation() {}}); },
  };
}
function render(plugin, links, observers = [], sharedDocument) {
  const element = {querySelector: () => links[0], querySelectorAll: () => links,
    ownerDocument: sharedDocument || {defaultView: {IntersectionObserver: class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() {} unobserve() {} disconnect() { this.disconnected = true; }
    }}}};
  let child;
  plugin.processor(element, {addChild(value) { child = value; child.onload(); }});
  return child;
}

test('disabling while settings load is pending cannot resurrect a plugin', async t => {
  const {plugin, events} = fixture(t); let release;
  plugin.loadData = () => new Promise(resolve => { release = resolve; });
  const loading = plugin.onload(); plugin.onunload(); release({}); await loading;
  assert.equal(plugin.api, undefined); assert.equal(plugin.transport, undefined);
  assert.equal(events.includes('cloud-reference:ready'), false);
});
test('failed registration tears down initialized resources before propagating error', async t => {
  const {plugin, events} = fixture(t);
  plugin.addCommand = () => { throw Error('fixture registration failure'); };
  await assert.rejects(plugin.onload(), /registration failure/);
  assert.equal(plugin.transport.closed, true); assert.equal(plugin.credentials.lifetime.signal.aborted, true);
  assert.equal(plugin.api, undefined); assert.equal(events.includes('cloud-reference:ready'), false);
});
test('one failing view cleanup cannot prevent network and credential teardown', async t => {
  const {plugin} = fixture(t); await plugin.onload(); let modalClosed = 0;
  plugin.renderChildren.add({unload() { throw Error('fixture broken view'); }});
  plugin.modals.add({close() { modalClosed++; }});
  assert.doesNotThrow(() => plugin.onunload());
  assert.equal(modalClosed, 1); assert.equal(plugin.transport.closed, true);
  assert.equal(plugin.credentials.lifetime.signal.aborted, true); assert.equal(plugin.modals.size, 0);
});
test('repeated unload emits exactly one lifecycle notification', async t => {
  const {plugin, events} = fixture(t); await plugin.onload(); plugin.onunload(); plugin.onunload();
  assert.equal(events.filter(name => name === 'cloud-reference:unloaded').length, 1);
});
test('default opener uses freshly resolved extension with only one metadata request', async t => {
  const {plugin} = fixture(t); await plugin.onload(); let queries = 0, opened;
  plugin.supportsBaiduClient = () => true;
  plugin.launchBaiduClient = () => { throw Error('wrong opener'); };
  plugin.settings.openers.pdf = 'pdf-reader'; plugin.settings.openers.mp4 = 'video-reader';
  plugin.provider.stat = async () => { queries++; return {...ref, name: 'new.mp4', path: '/renamed/new.mp4'}; };
  plugin.service.registerOpener({id: 'pdf-reader', canOpen: r => r.name.endsWith('.pdf'), open() { throw Error('wrong opener'); }});
  plugin.service.registerOpener({id: 'video-reader', canOpen: r => r.name.endsWith('.mp4'), open(r) { opened = r; }});
  await plugin.open(ref); assert.equal(opened.name, 'new.mp4'); assert.equal(queries, 1);
});
test('extension named constructor does not resolve through Object.prototype', async t => {
  const {plugin} = fixture(t); await plugin.onload(); let destination;
  plugin.supportsBaiduClient = () => false;
  const item = {...ref, name: 'file.constructor', path: '/file.constructor'};
  plugin.provider.stat = async () => item; plugin.external = async url => { destination = url; };
  await plugin.open(item); assert.match(destination, /^https:\/\/pan\.baidu\.com\//);
});
test('macOS file and folder defaults dispatch the updated location to Baidu Netdisk', async t => {
  const {plugin} = fixture(t);
  await plugin.onload();
  plugin.supportsBaiduClient = () => true;
  const launches = [];
  plugin.launchBaiduClient = (url, {signal}) => {
    assert.equal(signal.aborted, false);
    const value = url.split('?param=')[1];
    launches.push(JSON.parse(Buffer.from(value, 'base64').toString('utf8')));
  };
  plugin.external = () => { throw Error('unexpected web launch'); };
  plugin.pick = () => { throw Error('unexpected Obsidian picker'); };
  let resolves = 0;
  plugin.provider.stat = async entry => {
    resolves++;
    return {...entry, path: '/moved/' + entry.name};
  };
  await plugin.open(ref);
  await plugin.open({...ref, kind: 'folder', name: 'folder', path: '/folder'});
  assert.equal(resolves, 2);
  assert.equal(launches[0].fs_id, ref.fileId);
  assert.equal(launches[0].path, '/moved/old.pdf');
  assert.deepEqual(launches[1], {path: '/moved/folder', is_dir: 1});
});
test('failed native launch does not redirect, while an explicit web opener remains available', async t => {
  const {plugin} = fixture(t);
  await plugin.onload();
  plugin.supportsBaiduClient = () => true;
  plugin.provider.stat = async entry => entry;
  plugin.launchBaiduClient = async () => { throw Error('fixture missing client'); };
  const launches = [];
  plugin.external = async url => { launches.push(url); };
  await assert.rejects(plugin.open(ref), /fixture missing client/);
  assert.deepEqual(launches, []);
  await plugin.open(ref, {opener: 'web'});
  assert.match(launches[0], /^https:\/\/pan\.baidu\.com\//);
});
test('the explicit Obsidian folder picker remains independent of the client default', async t => {
  const {plugin} = fixture(t);
  await plugin.onload();
  plugin.supportsBaiduClient = () => true;
  const folder = {...ref, kind: 'folder', name: 'folder', path: '/folder'};
  const active = new AbortController();
  const picks = [];
  plugin.pick = async options => { picks.push(options); return null; };
  plugin.launchBaiduClient = () => { throw Error('unexpected app launch'); };
  await plugin.browseFolder(folder, {signal: active.signal});
  assert.deepEqual(picks, [{folder: {...folder, v: 1}, signal: active.signal, intent: 'browse'}]);
});
test('external opener receives a frozen credential-free identity', async () => {
  const service = new CloudService({stat: async () => ({...ref, accessToken: 'fixture-not-public'})});
  service.registerOpener({id: 'reader', canOpen(r) { assert.equal(Object.isFrozen(r), true); assert.equal(r.accessToken, undefined); return true; },
    open(r) { assert.equal(r.accessToken, undefined); }});
  try { await service.openWith('reader', ref); } finally { service.close(); }
});
test('reprocessing the same anchor cannot install duplicate handlers', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(); let opens = 0;
  plugin.open = async () => { opens++; }; render(plugin, [a]); render(plugin, [a]);
  a.emit('click'); await tick(); assert.equal(opens, 1); assert.equal(a.handlers.get('click').size, 1);
});
test('dynamic label is restored on unload so reenabling can follow later renames', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor();
  plugin.resolve = async () => ({...ref, name: 'second.pdf', path: '/moved/second.pdf'});
  const child = render(plugin, [a]); a.emit('mouseenter'); await tick();
  assert.equal(a.textContent, 'second.pdf'); child.unload();
  assert.equal(a.textContent, ref.name); assert.equal(a.title, ref.path); assert.equal(a.classes.has('cr-link'), false);
  plugin.resolve = async () => ({...ref, name: 'third.pdf'});
  render(plugin, [a]); a.emit('mouseenter'); await tick(); assert.equal(a.textContent, 'third.pdf');
});
test('label lookup cannot overwrite an anchor repurposed by another renderer', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(); let release;
  plugin.resolve = () => new Promise(resolve => { release = resolve; });
  render(plugin, [a]); a.emit('mouseenter');
  a.setAttribute('href', 'https://example.invalid/different'); a.textContent = 'other'; a.title = 'other title';
  release({...ref, name: 'late.pdf', path: '/late.pdf'}); await tick();
  assert.equal(a.textContent, 'other'); assert.equal(a.title, 'other title'); plugin.onunload();
  assert.equal(a.textContent, 'other'); assert.equal(a.title, 'other title');
});
test('disabling dynamic names also stops already mounted observers', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(), observers = []; let queries = 0;
  plugin.resolve = async () => { queries++; return ref; }; render(plugin, [a], observers);
  plugin.settings.dynamicNames = false; observers[0].callback([{target: a, isIntersecting: true}]); await tick();
  assert.equal(queries, 0);
});
test('many hover events on one pending link share a single render request', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(); let queries = 0, release;
  plugin.resolve = () => { queries++; return new Promise(resolve => { release = resolve; }); };
  render(plugin, [a]); for (let i = 0; i < 100; i++) a.emit('mouseenter');
  assert.equal(queries, 1); release(ref); await tick();
});

test('custom labels are not automatically queried merely by entering the viewport', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(ref, '我的重点教材'), observed = [];
  const child = render(plugin, [a], observed); let requests = 0;
  plugin.resolve = async () => { requests++; return {...ref, name: 'new.pdf'}; };
  observed[0]?.callback([{target: a, isIntersecting: true}]); await tick(); assert.equal(requests, 0);
  a.emit('mouseenter'); await tick(); assert.equal(requests, 1); assert.equal(a.textContent, '我的重点教材');
  child.unload(); assert.equal(a.textContent, '我的重点教材');
});
test('a late name response is discarded after dynamic names have been disabled', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(); let release;
  plugin.resolve = () => new Promise(resolve => { release = resolve; }); render(plugin, [a]); a.emit('mouseenter');
  plugin.settings.dynamicNames = false; release({...ref, name: 'late.pdf', path: '/late.pdf'}); await tick();
  assert.equal(a.textContent, ref.name); assert.equal(a.title, ref.path);
});
test('unloading a link without an original title does not leave a generated title', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(); a.removeAttribute('title');
  plugin.resolve = async () => ({...ref, path: '/current.pdf'}); const child = render(plugin, [a]);
  a.emit('mouseenter'); await tick(); assert.equal(a.title, '/current.pdf'); child.unload();
  assert.equal(a.getAttribute('title'), null); assert.ok([...a.handlers.values()].every(handlers => handlers.size === 0));
});
test('independent source labels survive sharing one metadata lookup', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const one = anchor(), two = anchor(ref, '自定义标题'); let loads = 0, release;
  plugin.provider.stat = () => { loads++; return new Promise(resolve => { release = resolve; }); };
  render(plugin, [one]); render(plugin, [two]); one.emit('mouseenter'); two.emit('mouseenter'); await tick();
  assert.equal(loads, 1); release({...ref, name: 'new.pdf'}); await tick();
  assert.equal(one.textContent, 'new.pdf'); assert.equal(two.textContent, '自定义标题');
});
test('late observer callbacks after unload do not initiate new requests', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(), observers = []; let requests = 0;
  plugin.resolve = async () => { requests++; return ref; }; const child = render(plugin, [a], observers); child.unload();
  observers[0].callback([{target: a, isIntersecting: true}]); a.emit('mouseenter'); await tick();
  assert.equal(requests, 0); assert.equal(observers[0].disconnected, true);
});
test('repurposed links retain their native click behavior', async t => {
  const {plugin} = fixture(t); await plugin.onload(); const a = anchor(); let opens = 0, prevented = 0;
  plugin.open = async () => { opens++; }; render(plugin, [a]); a.setAttribute('href', 'https://example.invalid/other');
  for (const fn of a.handlers.get('click')) fn({preventDefault() { prevented++; }, stopPropagation() {}});
  await tick(); assert.equal(opens, 0); assert.equal(prevented, 0);
});
test('an opener unregistered during its capability check is never invoked', async () => {
  const service = new CloudService({stat: async () => ref}); let opened = false, remove;
  remove = service.registerOpener({id: 'reader', canOpen() { remove(); return true; }, open() { opened = true; }});
  await assert.rejects(service.openWith('reader', ref), e => e.code === 'opener'); assert.equal(opened, false); service.close();
});
test('async capability checks are rejected without leaking a rejected promise', async () => {
  const service = new CloudService({stat: async () => ref}); let opened = false;
  service.registerOpener({id: 'reader', canOpen() { return Promise.reject(Error('fixture async check')); }, open() { opened = true; }});
  await assert.rejects(service.openWith('reader', ref), e => e.code === 'opener'); await tick();
  assert.equal(opened, false); service.close();
});

test('one viewport observer serves 100 simultaneously mounted sections per document and releases all anchors', async t => {
  const {plugin} = fixture(t); await plugin.onload();
  const observers = [], first = render(plugin, [anchor()], observers);
  const sections = [first];
  for (let i = 1; i < 100; i++) sections.push(render(plugin, [anchor()], observers, first.containerEl.ownerDocument));
  assert.equal(observers.length, 1);
  const popupObservers = [], popup = render(plugin, [anchor()], popupObservers);
  assert.equal(popupObservers.length, 1);
  for (const child of sections.slice(1)) child.unload();
  assert.ok(!observers[0].disconnected);
  first.unload();
  assert.equal(observers[0].disconnected, true);
  assert.ok(!popupObservers[0].disconnected);
  popup.unload();
});

test('changing dynamic names on an open note restores snapshots and isolates previous requests', async t => {
  const {plugin} = fixture(t); await plugin.onload();
  const a = anchor(), observers = [];
  plugin.settings.dynamicNames = false;
  const child = render(plugin, [a], observers);
  assert.equal(observers.length, 0);
  plugin.settings.dynamicNames = true; child.setDynamicNames(true);
  plugin.resolve = async () => ({...ref, name: 'renamed.pdf', path: '/renamed.pdf'});
  observers[0].callback([{target: a, isIntersecting: true}]); await tick();
  assert.equal(a.textContent, 'renamed.pdf');
  let release, signal;
  plugin.resolve = (_, options) => { signal = options.signal; return new Promise(r => { release = r; }); };
  a.emit('mouseenter');
  plugin.settings.dynamicNames = false; child.setDynamicNames(false);
  assert.equal(signal.aborted, true);
  assert.equal(a.textContent, ref.name); assert.equal(a.title, ref.path);
  plugin.settings.dynamicNames = true; child.setDynamicNames(true);
  plugin.resolve = async () => ({...ref, name: 'latest.pdf', path: '/latest.pdf'});
  observers.at(-1).callback([{target: a, isIntersecting: true}]); await tick();
  release({...ref, name: 'stale.pdf', path: '/stale.pdf'}); await tick();
  assert.equal(a.textContent, 'latest.pdf'); assert.equal(a.title, '/latest.pdf');
  a.textContent = 'manual'; a.title = 'manual title';
  plugin.settings.dynamicNames = false; child.setDynamicNames(false);
  assert.equal(a.textContent, 'manual'); assert.equal(a.title, 'manual title');
});

test('opening respects folder and file preferences, with explicit openers and extension overrides taking precedence', async t => {
  const {plugin} = fixture(t);
  plugin.loadData = async () => ({fileOpenMode: 'web', folderOpenMode: 'browse', openers: {pdf: 'baidu-client'}});
  await plugin.onload(); plugin.supportsBaiduClient = () => true;
  let stats = 0; const opened = [];
  plugin.provider.stat = async entry => { stats++; return entry; };
  plugin.launchBaiduClient = async () => opened.push('native');
  plugin.external = async () => opened.push('web');
  plugin.pick = async () => { opened.push('picker'); return null; };
  await plugin.open({...ref, kind: 'folder'});
  assert.equal(stats, 0);
  await plugin.open(ref);
  await plugin.open({...ref, name: 'other.txt', path: '/other.txt'});
  await plugin.open(ref, {opener: 'web'});
  assert.deepEqual(opened, ['picker', 'native', 'web', 'web']);
  assert.equal(stats, 3);
  plugin.settings.folderOpenMode = 'web'; await plugin.open({...ref, kind: 'folder'});
  assert.equal(opened.at(-1), 'web');
});

test('preferences from another platform use its available defaults and invalid saved values are ignored', async t => {
  const {plugin} = fixture(t);
  plugin.loadData = async () => ({fileOpenMode: 'baidu-client', folderOpenMode: 'baidu-client', dynamicNames: false,
    searchMode: 'unexpected', defaultAccountId: 123, openers: {txt: 'reader', INVALID: 'unused'}});
  await plugin.onload(); plugin.supportsBaiduClient = () => false;
  assert.equal(plugin.settings.dynamicNames, false);
  assert.equal(plugin.settings.defaultAccountId, null);
  assert.equal(plugin.settings.searchMode, 'auto');
  assert.deepEqual(Object.keys(plugin.settings.openers), ['txt']);
  const opened = []; plugin.pick = async () => { opened.push('browse'); return null; };
  plugin.external = async () => opened.push('web');
  plugin.provider.stat = async entry => entry;
  await plugin.open({...ref, kind: 'folder'}); await plugin.open(ref);
  assert.deepEqual(opened, ['browse', 'web']);
  assert.equal(plugin.settings.fileOpenMode, 'baidu-client');
});

test('cache settings change retention immediately while active consumers still share their request', async t => {
  const {plugin} = fixture(t); plugin.loadData = async () => ({metadataCacheMode: 'short'}); await plugin.onload();
  const {service} = plugin;
  let now = 0, calls = 0, release;
  service.cache.now = () => now;
  plugin.provider.stat = async () => ({...ref, name: 'name-' + ++calls});
  await plugin.resolve(ref); now += 29999;
  assert.equal((await plugin.resolve(ref)).name, 'name-1');
  now++; assert.equal((await plugin.resolve(ref)).name, 'name-2');
  plugin.provider.stat = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = plugin.resolve(ref, {fresh: true}); await tick();
  service.cache.clearStored(); service.setMetadataCacheMode('off');
  const other = plugin.resolve(ref); await tick();
  assert.equal(calls, 3);
  release(ref); await Promise.all([first, other]);
  assert.equal(service.cache.diagnostics().entries, 0);
  service.setMetadataCacheMode('standard'); assert.equal(service.cache.ttl, 120000);
});

test('50 visible labels already in cache all render even when their count exceeds the name queue budget', async t => {
  const {plugin} = fixture(t); await plugin.onload();
  const links = Array.from({length: 50}, (_, i) => {
    const item = {...ref, fileId: String(i + 1)};
    plugin.service.cache.prime('baidu:123:file:' + item.fileId, {...item, name: i + '.pdf'});
    return anchor(item);
  });
  const observed = []; render(plugin, links, observed);
  observed[0].callback(links.map(target => ({target, isIntersecting: true})));
  assert.deepEqual(links.map(a => a.textContent), links.map((_, i) => i + '.pdf'));
  assert.equal(plugin.names.gate.peak, 0);
  assert.equal(plugin.transport.count, 0);
  assert.equal(plugin.service.cache.diagnostics().hits, 50);
});
