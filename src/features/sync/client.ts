import type {CommitResult,Entity,Mutation} from '../../domain/contracts';
import {LocalDatabase,type Snapshot} from './db';
import {OfflineQueue} from './queue';
export type {Snapshot};
export interface SyncTransport{snapshot():Promise<Snapshot>;changes(cursor:number):Promise<Snapshot>;commit(mutation:Mutation):Promise<CommitResult>}
export class SyncTransportError extends Error{constructor(public status:number,public code:string){super(code);}}
export type SyncStatus='local'|'syncing'|'synced'|'offline'|'conflict'|'error'|'locked';
export class SyncClient{
  status:SyncStatus='local';lastError:unknown=null;
  private queue:OfflineQueue;private running:Promise<{pending:number;conflicts:Entity[]}>|null=null;private resyncRequested=false;private stopped=false;private cleanup:(()=>void)|null=null;
  constructor(readonly db:LocalDatabase,private transport:SyncTransport,private changed:()=>void=()=>{}){this.queue=new OfflineQueue(db);}
  private active(){if(this.stopped)throw new DOMException('Sync stopped','AbortError');}
  async enqueue(op:Mutation){this.active();await this.queue.enqueue(op);this.status='local';this.changed();}
  async save(changes:Entity[],viewedRevision:number){this.active();const mutation=await this.db.appendChanges(changes,viewedRevision);this.status='local';this.changed();return mutation;}
  private async pull(){
    const state=await this.db.read();this.active();
    if(!state.initialized){const s=await this.transport.snapshot();this.active();await this.db.applyRemote(s,true);return;}
    try{const s=await this.transport.changes(state.revision);this.active();await this.db.applyRemote(s);}catch(error){
      if(!(error instanceof SyncTransportError&&error.status===410))throw error;
      const s=await this.transport.snapshot();this.active();await this.db.applyRemote(s,true,state.revision);
    }
  }
  syncOnce():Promise<{pending:number;conflicts:Entity[]}>{
    if(this.running){this.resyncRequested=true;return this.running;}
    this.running=this.execute().finally(()=>{
      this.running=null;
      if(this.stopped)return;
      this.changed();
      if(this.resyncRequested){this.resyncRequested=false;queueMicrotask(()=>{if(!this.stopped)void this.syncOnce().catch(()=>{});});}
    });return this.running;
  }
  private async execute(){
    this.active();this.status='syncing';this.changed();this.lastError=null;
    try{
      await this.pull();
      while(true){
        this.active();const next=await this.queue.first();if(!next||next.status==='conflict')break;
        const result=await this.transport.commit(next.mutation);this.active();
        if(!result.ok){await this.db.markConflict({revision:result.revision,entities:result.conflict});break;}
        if(result.revision!==next.mutation.baseRevision+1)throw new SyncTransportError(502,'invalid_commit_response');
        await this.queue.acknowledge(next.mutation.opId,result.revision);
      }
      await this.pull();const state=await this.db.read();this.status=state.pending.some(r=>r.status==='conflict')?'conflict':state.pending.length?'local':'synced';
      return {pending:state.pending.length,conflicts:state.pending.filter(r=>r.status==='conflict').flatMap(r=>r.mutation.changes)};
    }catch(error){
      if(this.stopped)throw error;
      this.lastError=error;
      if(error instanceof SyncTransportError&&error.status===401||error instanceof Error&&error.message==='signed_out'){this.status='locked';throw error;}
      this.status=error instanceof TypeError?'offline':'error';const state=await this.db.read();
      return {pending:state.pending.length,conflicts:state.pending.filter(r=>r.status==='conflict').flatMap(r=>r.mutation.changes)};
    }
  }
  async resolve(opId:string,choice:'server'|'local',reviewedRevision?:number){this.active();await this.db.resolve(opId,choice,reviewedRevision);this.changed();}
  start(){
    this.active();if(this.cleanup)return this.cleanup;
    const trigger=()=>{if(!document.hidden)void this.syncOnce().catch(()=>{});};
    const interval=window.setInterval(trigger,15000);window.addEventListener('online',trigger);window.addEventListener('focus',trigger);document.addEventListener('visibilitychange',trigger);trigger();
    this.cleanup=()=>{window.clearInterval(interval);window.removeEventListener('online',trigger);window.removeEventListener('focus',trigger);document.removeEventListener('visibilitychange',trigger);};return this.cleanup;
  }
  stop(){this.stopped=true;this.cleanup?.();this.cleanup=null;}
}
function parseSnapshot(value:unknown):Snapshot{
  if(!value||typeof value!=='object'||!('revision' in value)||!Number.isSafeInteger(value.revision)||Number(value.revision)<0||!('entities' in value)||!Array.isArray(value.entities))throw new SyncTransportError(502,'invalid_snapshot');
  const s=value as Snapshot;
  if(!s.entities.every(e=>e&&typeof e.id==='string'&&typeof e.kind==='string'&&typeof e.deleted==='boolean'&&Number.isSafeInteger(e.revision)&&e.revision>=0&&e.revision<=s.revision))throw new SyncTransportError(502,'invalid_snapshot');return s;
}
export class HttpTransport implements SyncTransport{
  private async call(path:string,body?:unknown){
    const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data:unknown=await response.json();return {response,data};
  }
  private check(response:Response,data:unknown){if(!response.ok){const code=data&&typeof data==='object'&&'error' in data&&typeof data.error==='string'?data.error:'request_failed';throw new SyncTransportError(response.status,code);}}
  async snapshot(){const {response,data}=await this.call('/api/snapshot');this.check(response,data);return parseSnapshot(data);}
  async changes(cursor:number){const {response,data}=await this.call('/api/changes?cursor='+cursor);this.check(response,data);return parseSnapshot(data);}
  async commit(mutation:Mutation):Promise<CommitResult>{
    const {response,data}=await this.call('/api/commit',mutation);
    if(data&&typeof data==='object'&&'ok' in data&&'revision' in data&&Number.isSafeInteger(data.revision)&&Number(data.revision)>=0){
      if(response.ok&&data.ok===true)return {ok:true,revision:Number(data.revision)};
      if(response.status===409&&data.ok===false&&'conflict' in data){const s=parseSnapshot({revision:data.revision,entities:data.conflict});return {ok:false,revision:s.revision,conflict:s.entities};}
    }
    this.check(response,data);throw new SyncTransportError(502,'invalid_commit_response');
  }
}
