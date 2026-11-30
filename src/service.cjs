'use strict';
const {reference,keyOf,parseLink,fail}=require('./reference.cjs');
const {MetadataCache,check,aborted}=require('./runtime.cjs');
const {pageOffset,searchKeyword}=require('./baidu.cjs');
const {BAIDU_CLIENT}=require('./native.cjs');
class CloudService{
  constructor(provider){this.provider=provider;this.cache=new MetadataCache();this.openers=new Map();this.closed=false;}
  setMetadataCacheMode(mode) {
    const ttl = mode === 'off' ? 0 : mode === 'short' ? 30000 : 120000;
    if (ttl === this.cache.ttl) return;
    this.cache.ttl = ttl;
    this.cache.clearStored();
  }
  resolve(input,{signal,fresh=false}={}){
    if(this.closed||signal?.aborted)return Promise.reject(aborted());
    const r=typeof input==='string'?parseLink(input):reference(input),key=keyOf(r);
    if(fresh)this.cache.evict(key);
    return this.cache.get(key,s=>this.provider.stat(r,s),signal);
  }
  async browse(input,{offset=0,signal}={}) {
    pageOffset(offset);
    return this.readPage(input, signal, folder => this.provider.list(folder, {offset, signal}));
  }
  async search(input,query,{offset=0,signal}={}) {
    const keyword = searchKeyword(query);
    pageOffset(offset, 50);
    return this.readPage(input, signal, folder => this.provider.search(folder, keyword, {offset, signal}));
  }
  async readPage(input, signal, load) {
    const ref = typeof input === 'string' ? parseLink(input) : reference(input);
    if (ref.kind !== 'folder') fail('invalid', '资源不是目录。');
    const generation = this.cache.generation;
    const folder = await this.resolve(ref, {signal, fresh: true});
    check(signal);
    if (this.cache.generation !== generation) throw aborted();
    const revision = this.cache.revision;
    const sequence = this.cache.nextSequence();
    const page = await load(folder);
    check(signal);
    if (this.cache.generation !== generation) throw aborted();
    // A later explicit refresh may have found a moved/deleted resource. Keep
    // this page for its caller without using it to refill invalidated entries.
    if (this.cache.ttl && this.cache.revision === revision) {
      for (const item of page.items) this.cache.prime(keyOf(item), item, sequence);
    }
    return {...page, folder};
  }
  registerOpener(o){if(this.closed)fail('unloaded','插件已停用。');if(!o||o.id==='web'||o.id===BAIDU_CLIENT||!/^[a-z][a-z0-9-]{0,63}$/.test(o.id||'')||typeof o.canOpen!=='function'||typeof o.open!=='function'||this.openers.has(o.id))fail('invalid','打开器无效或重复。');const item=Object.freeze({...o});this.openers.set(item.id,item);return ()=>{if(this.openers.get(item.id)===item)this.openers.delete(item.id);};}
  async openWith(id,input,{signal}={}){
    const opener=this.openers.get(id);if(!opener)fail('opener','打开器未安装或已停用。');
    const current=await this.resolve(input,{signal,fresh:true});
    return this.openResolvedWith(id,current,{signal,expected:opener});
  }
  // Internal only: use a just-resolved resource without a second metadata call.
  openResolvedWith(id,input,{signal,expected=this.openers.get(id)}={}){
    check(signal);
    if(this.closed||!expected||this.openers.get(id)!==expected)fail('opener','打开器已经停用。');
    const current=reference(input);
    if(!this.supportsOpener(expected,current))fail('opener','打开器不支持此资源。');
    check(signal);
    if(this.closed||this.openers.get(id)!==expected)fail('opener','打开器已经停用。');
    return expected.open(current,{signal});
  }
  supportsOpener(opener,input){
    const supported=opener.canOpen(reference(input));
    if(supported&&typeof supported.then==='function'){
      Promise.resolve(supported).catch(()=>{});
      fail('opener','打开器能力检查必须同步返回布尔值。');
    }
    return supported===true;
  }
  close(){this.closed=true;this.cache.close();this.openers.clear();}
}
module.exports={CloudService};
