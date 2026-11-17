import type {Entity,Mutation} from '../../domain/contracts';
export type Snapshot={revision:number;entities:Entity[]};
export type Pending={seq?:number;mutation:Mutation;status:'pending'|'conflict';remote?:Entity[];remoteRevision?:number};
export type Resolution={mutation:Mutation;remote:Entity[];remoteRevision:number;choice:'server'|'local';resolvedAt:string};
export type LocalState=Snapshot&{initialized:boolean;pending:Pending[];history:Resolution[]};
export const revisionForView=(state:LocalState)=>Math.max(state.revision,...state.pending.filter(p=>p.status==='pending').map(p=>p.mutation.baseRevision+1));
type Meta={revision:number;initialized:boolean};
const get=<T>(r:IDBRequest<T>)=>new Promise<T>((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
export class LocalDatabase{
  private connection:Promise<IDBDatabase>|null=null;private closed=false;
  private factory:IDBFactory;
  readonly name:string;
  private sessionExpires:number;
  constructor(readonly ownerId:string,options:{indexedDB?:IDBFactory;sessionExpires?:number}={}){
    if(!/^[\w-]{1,128}$/.test(ownerId))throw Error('invalid_owner');
    this.name='moy-ritm:'+ownerId;this.factory=options.indexedDB||globalThis.indexedDB;this.sessionExpires=options.sessionExpires??Number.MAX_SAFE_INTEGER;
  }
  private open(){
    if(this.closed)throw Error('database_closed');
    if(!this.connection)this.connection=new Promise<IDBDatabase>((resolve,reject)=>{
      const r=this.factory.open(this.name,1);
      r.onupgradeneeded=()=>{const db=r.result;db.createObjectStore('meta');db.createObjectStore('base',{keyPath:'id'});const outbox=db.createObjectStore('outbox',{keyPath:'seq',autoIncrement:true});outbox.createIndex('opId','mutation.opId',{unique:true});db.createObjectStore('history',{autoIncrement:true});};
      r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result);};r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('database_blocked'));
    });return this.connection;
  }
  private async tx<T>(names:string[],mode:IDBTransactionMode,fn:(tx:IDBTransaction)=>Promise<T>,logout=false):Promise<T>{
    const db=await this.open(),tx=db.transaction([...new Set(['meta',...names])],mode);
    const done=new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error||Error('storage_aborted'));tx.onerror=()=>reject(tx.error||Error('storage_error'));});
    try{if(!logout&&Number(await get(tx.objectStore('meta').get('loggedOutThrough')))>=this.sessionExpires)throw Error('signed_out');const value=await fn(tx);await done;return value;}catch(error){try{tx.abort();}catch{}await done.catch(()=>{});throw error;}
  }
  private async meta(tx:IDBTransaction):Promise<Meta>{return (await get(tx.objectStore('meta').get('state')) as Meta|undefined)||{revision:0,initialized:false};}
  async read():Promise<LocalState>{return this.tx(['meta','base','outbox','history'],'readonly',async tx=>{
    const [meta,base,pending,history]=await Promise.all([this.meta(tx),get(tx.objectStore('base').getAll()) as Promise<Entity[]>,get(tx.objectStore('outbox').getAll()) as Promise<Pending[]>,get(tx.objectStore('history').getAll()) as Promise<Resolution[]>]);
    const projection=new Map(base.map(e=>[e.id,e]));for(const row of pending)for(const e of row.mutation.changes)projection.set(e.id,e);
    return {...meta,entities:Array.from(projection.values()),pending,history};
  });}
  private async add(input:Mutation|Entity[],viewedRevision?:number):Promise<Mutation>{return this.tx(['meta','base','outbox'],'readwrite',async tx=>{
    const meta=await this.meta(tx),store=tx.objectStore('outbox'),rows=await get(store.getAll()) as Pending[];
    const mutation=structuredClone(Array.isArray(input)?{opId:crypto.randomUUID(),baseRevision:viewedRevision!,changes:input}:input);
    if(mutation.changes.length>100||new TextEncoder().encode(JSON.stringify(mutation)).length>262144)throw Error('mutation_too_large');
    const existing=rows.find(r=>r.mutation.opId===mutation.opId);
    if(existing){if(JSON.stringify(existing.mutation)!==JSON.stringify(mutation))throw Error('operation_reused');return mutation;}
    const blocked=rows.some(r=>r.status==='conflict'),base=blocked?await get(tx.objectStore('base').getAll()) as Entity[]:undefined;
    await get(store.add({mutation,status:blocked?'conflict':'pending',...(blocked?{remote:base,remoteRevision:meta.revision}:{})} satisfies Pending));return mutation;
  });}
  async enqueue(mutation:Mutation):Promise<void>{await this.add(mutation);}
  async appendChanges(changes:Entity[],viewedRevision:number):Promise<Mutation>{
    if(!Number.isSafeInteger(viewedRevision)||viewedRevision<0)throw Error('invalid_view_revision');
    return this.add(changes,viewedRevision);
  }
  private async apply(tx:IDBTransaction,snapshot:Snapshot,replace:boolean,resetFrom?:number){
    const meta=await this.meta(tx);
    if(snapshot.revision<meta.revision&&resetFrom!==meta.revision)return;
    if(resetFrom!==undefined&&resetFrom!==meta.revision)return;
    const store=tx.objectStore('base');if(replace)await get(store.clear());
    for(const row of snapshot.entities){const previous=replace?null:await get(store.get(row.id)) as Entity|undefined;if(!previous||previous.revision<=row.revision)await get(store.put(row));}
    await get(tx.objectStore('meta').put({revision:snapshot.revision,initialized:true},'state'));
  }
  async applyRemote(snapshot:Snapshot,replace=false,resetFrom?:number){await this.tx(['meta','base'],'readwrite',tx=>this.apply(tx,snapshot,replace,resetFrom));}
  async acknowledge(opId:string,revision:number){await this.tx(['meta','base','outbox'],'readwrite',async tx=>{
    const outbox=tx.objectStore('outbox'),row=await get(outbox.index('opId').get(opId)) as Pending|undefined;
    if(!row||row.seq===undefined)return;
    if(revision!==row.mutation.baseRevision+1)throw Error('invalid_receipt');
    const base=tx.objectStore('base'),meta=await this.meta(tx);
    // A newer base already reflects or supersedes this receipt (including a restore).
    // Old acknowledgements only clear the outbox; they must not resurrect absent rows.
    if(revision>meta.revision)for(const change of row.mutation.changes){const previous=await get(base.get(change.id)) as Entity|undefined;if(!previous||previous.revision<=revision)await get(base.put({...change,revision}));}
    // Advancing across a gap would skip other devices' unseen changes.
    if(meta.revision===row.mutation.baseRevision)await get(tx.objectStore('meta').put({...meta,revision},'state'));
    await get(outbox.delete(row.seq));
  });}
  async markConflict(snapshot:Snapshot){await this.tx(['meta','base','outbox'],'readwrite',async tx=>{
    await this.apply(tx,snapshot,true);const meta=await this.meta(tx),remote=await get(tx.objectStore('base').getAll()) as Entity[];
    const store=tx.objectStore('outbox'),rows=await get(store.getAll()) as Pending[];
    // Every later operation is also blocked: its old base may accidentally match
    // the server's next revision and revive an entity the user just deleted.
    for(const row of rows)await get(store.put({...row,status:'conflict',remote,remoteRevision:meta.revision}));
  });}
  async resolve(opId:string,choice:'server'|'local',reviewedRevision?:number){
    await this.tx(['meta','base','outbox','history'],'readwrite',async tx=>{
      const store=tx.objectStore('outbox'),rows=await get(store.getAll()) as Pending[],row=rows.find(r=>r.mutation.opId===opId);
      if(!row||row.status!=='conflict'||row.seq===undefined)return;
      if(reviewedRevision!==undefined&&reviewedRevision!==row.remoteRevision)throw Error('stale_conflict');
      const baseRevision=row.remoteRevision!;
      await get(tx.objectStore('history').add({mutation:row.mutation,remote:row.remote||[],remoteRevision:baseRevision,choice,resolvedAt:new Date().toISOString()} satisfies Resolution));await get(store.delete(row.seq));
      if(choice==='local'){
        await get(store.add({mutation:{opId:crypto.randomUUID(),baseRevision,changes:row.mutation.changes},status:'pending'} satisfies Pending));
      }
    });
  }
  async clearForLogout(approvedOpIds:readonly string[]){
    await this.tx(['meta','base','outbox','history'],'readwrite',async tx=>{
      const pending=await get(tx.objectStore('outbox').getAll()) as Pending[];
      if(pending.some(p=>!approvedOpIds.includes(p.mutation.opId)))throw Error('pending_changed');
      for(const name of ['base','outbox','history'])await get(tx.objectStore(name).clear());
      const meta=tx.objectStore('meta'),previous=Number(await get(meta.get('loggedOutThrough')))||0;await get(meta.clear());
      // Other tabs with this old session cannot write after the atomic clear.
      await get(meta.put(Math.max(previous,this.sessionExpires),'loggedOutThrough'));
    },true);
    await this.close();
  }
  async close(){if(this.closed)return;this.closed=true;if(this.connection)(await this.connection).close();}
  async destroy(){await this.close();await new Promise<void>((resolve,reject)=>{const r=this.factory.deleteDatabase(this.name);r.onsuccess=()=>resolve();r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('database_blocked'));});}
}
