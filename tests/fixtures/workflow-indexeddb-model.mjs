// Small transactional model for the isolated workflow fixture. This is not a
// substitute for IndexedDB/browser acceptance: it models queued requests,
// readwrite serialization, rollback and completion callbacks only.
export function installWorkflowIndexedDbModel({beforePut=()=>{}}={}) {
  const databases=new Map();
  const clone=value=>structuredClone(value);
  class Transaction {
    constructor(state,stores,mode) {
      this.state=state;this.stores=stores;this.mode=mode;this.requests=[];this.aborted=false;this.started=false;this.finished=false;
      const previous=state.tail;
      state.tail=new Promise(resolve=>{this.release=resolve;});
      previous.then(()=>{
        this.started=true;
        this.working=new Map(stores.map(name=>[name,{keyPath:state.stores.get(name).keyPath,map:clone(state.stores.get(name).map)}]));
        this.pump();
      });
    }
    objectStore(name){if(!this.stores.includes(name))throw new Error("Unknown transaction store");return new Store(this,name);}
    enqueue(run){if(this.aborted||this.finished)throw new Error("Inactive transaction");const req={};this.requests.push({req,run});return req;}
    abort(){if(this.finished)throw new Error("Inactive transaction");this.aborted=true;}
    pump(){
      if(this.aborted){this.finished=true;this.release();this.onabort?.();return;}
      const request=this.requests.shift();
      if(!request){this.finished=true;if(this.mode==="readwrite")for(const [name,store] of this.working)this.state.stores.set(name,store);this.release();this.oncomplete?.();return;}
      try{request.req.result=clone(request.run());request.req.onsuccess?.();}catch{this.aborted=true;}
      queueMicrotask(()=>this.pump());
    }
  }
  class Store {
    constructor(tx,name){this.tx=tx;this.name=name;}
    request(fn){return this.tx.enqueue(()=>fn(this.tx.working.get(this.name)));}
    get(key){return this.request(s=>s.map.get(key));}
    getAll(range,count){return this.request(s=>[...s.map.entries()].filter(([key])=>!range||(key>=range.lower&&key<=range.upper)).sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,count).map(([,value])=>value));}
    count(range){return this.request(s=>[...s.map.keys()].filter(key=>!range||(key>=range.lower&&key<=range.upper)).length);}
    put(value){return this.request(s=>{beforePut(value);s.map.set(value[s.keyPath],clone(value));return value[s.keyPath];});}
    add(value){return this.request(s=>{const key=value[s.keyPath];if(s.map.has(key))throw new Error("ConstraintError");s.map.set(key,clone(value));return key;});}
    delete(key){return this.request(s=>{s.map.delete(key);});}
  }
  globalThis.IDBObjectStore=Store;
  globalThis.IDBKeyRange={bound:(lower,upper)=>({lower,upper})};
  globalThis.indexedDB={
    open(name){const req={};queueMicrotask(()=>{
      const fresh=!databases.has(name);if(fresh)databases.set(name,{stores:new Map(),tail:Promise.resolve()});
      const state=databases.get(name);
      req.result={objectStoreNames:{contains:s=>state.stores.has(s)},createObjectStore:(s,opts)=>state.stores.set(s,{keyPath:opts.keyPath,map:new Map()}),transaction:(stores,mode)=>new Transaction(state,stores,mode),close(){}};
      if(fresh)req.onupgradeneeded?.();req.onsuccess?.();
    });return req;},
    deleteDatabase(name){const req={};queueMicrotask(()=>{databases.delete(name);req.onsuccess?.();});return req;},
  };
  return ()=>{delete globalThis.indexedDB;delete globalThis.IDBObjectStore;delete globalThis.IDBKeyRange;};
}
