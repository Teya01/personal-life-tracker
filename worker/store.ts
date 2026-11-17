import type {Entity,Mutation,CommitResult,Json} from '../src/domain/contracts';
import {validateProfile} from '../src/domain/profile';
import {digest,HttpError} from './auth';
import {exportSnapshot} from '../src/features/export/json';
const idPattern=/^[a-zA-Z0-9:_-]{1,128}$/;
function json(value:unknown,depth=0):Json{
  if(depth>16)throw new HttpError(400,'data_too_deep');
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(v=>json(v,depth+1));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,json(v,depth+1)]));
  throw new HttpError(400,'invalid_data');
}
export function validateMutation(input:unknown,maxChanges=100):Mutation{
  if(!input||typeof input!=='object')throw new HttpError(400,'invalid_mutation');
  const m=input as Record<string,unknown>;
  if(typeof m.opId!=='string'||!idPattern.test(m.opId)||!Number.isSafeInteger(m.baseRevision)||Number(m.baseRevision)<0||!Array.isArray(m.changes)||m.changes.length<1||m.changes.length>maxChanges)throw new HttpError(400,'invalid_mutation');
  const changes:Entity[]=m.changes.map((raw:unknown)=>{
    if(!raw||typeof raw!=='object')throw new HttpError(400,'invalid_entity');const e=raw as Record<string,unknown>;
    if(typeof e.id!=='string'||!idPattern.test(e.id)||typeof e.kind!=='string'||!/^[a-z][a-z0-9-]{0,48}$/.test(e.kind)||!Number.isSafeInteger(e.revision)||Number(e.revision)<0||typeof e.deleted!=='boolean')throw new HttpError(400,'invalid_entity');
    const data=json(e.data);if(e.kind==='profile'&&!e.deleted){try{validateProfile(data);}catch{throw new HttpError(400,'invalid_profile');}}
    return {id:e.id,kind:e.kind,revision:Number(e.revision),deleted:e.deleted,data};
  });
  if(new Set(changes.map(e=>e.id)).size!==changes.length)throw new HttpError(400,'duplicate_entity');
  return {opId:m.opId,baseRevision:Number(m.baseRevision),changes};
}
function canonical(value:Json):string{
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
type Row={id:string;kind:string;revision:number;deleted:number;body:string};
const entity=(r:Row):Entity=>({id:r.id,kind:r.kind,revision:r.revision,deleted:r.deleted===1,data:JSON.parse(r.body)});
export class Store{
  constructor(private db:D1Database){}
  async snapshot(ownerId:string):Promise<{revision:number;reminderEpoch:number;entities:Entity[]}>{
    const [owners,entities]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT revision,coalesce((SELECT epoch FROM owner_restore_state WHERE owner_id=owners.id),0) AS reminder_epoch FROM owners WHERE id=?').bind(ownerId),
      this.db.prepare('SELECT id,kind,revision,deleted,body FROM entities WHERE owner_id=? ORDER BY id').bind(ownerId),
    ]);
    if(!owners.results.length)throw new HttpError(401,'authentication_required');
    return {revision:Number(owners.results[0].revision),reminderEpoch:Number(owners.results[0].reminder_epoch),entities:(entities.results as Row[]).map(entity)};
  }
  async changesSince(ownerId:string,cursor:number):Promise<{revision:number;entities:Entity[]}>{
    if(!Number.isSafeInteger(cursor)||cursor<0)throw new HttpError(400,'invalid_cursor');
    const [owners,entities]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT revision,min_revision FROM owners WHERE id=?').bind(ownerId),
      this.db.prepare('SELECT id,kind,revision,deleted,body FROM entities WHERE owner_id=? AND revision>? ORDER BY revision,id').bind(ownerId,cursor),
    ]);
    if(!owners.results.length)throw new HttpError(401,'authentication_required');const owner=owners.results[0];
    if(cursor<Number(owner.min_revision)||cursor>Number(owner.revision))throw new HttpError(410,'cursor_reset');
    return {revision:Number(owner.revision),entities:(entities.results as Row[]).map(entity)};
  }
  async commit(ownerId:string,input:unknown,maxChanges=100):Promise<CommitResult>{
    const mutation=validateMutation(input,maxChanges),payloadHash=await digest(canonical(mutation));
    const receipt=()=>this.db.prepare('SELECT revision,payload_hash FROM operations WHERE owner_id=? AND op_id=?').bind(ownerId,mutation.opId).first<{revision:number;payload_hash:string}>();
    const prior=await receipt();if(prior){if(prior.payload_hash!==payloadHash)throw new HttpError(409,'operation_reused');return {ok:true,revision:prior.revision};}
    const guard=crypto.randomUUID();
    const statements=[
      this.db.prepare('UPDATE owners SET revision=revision+1,write_guard=? WHERE id=? AND revision=? AND NOT EXISTS(SELECT 1 FROM operations WHERE owner_id=? AND op_id=?)').bind(guard,ownerId,mutation.baseRevision,ownerId,mutation.opId),
      this.db.prepare('INSERT INTO operations SELECT id,?,?,revision FROM owners WHERE id=? AND write_guard=?').bind(mutation.opId,payloadHash,ownerId,guard),
      this.db.prepare('INSERT INTO reminder_outbox(owner_id,revision,created_at) SELECT id,revision,? FROM owners WHERE id=? AND write_guard=?').bind(Date.now(),ownerId,guard),
      ...mutation.changes.map(change=>this.db.prepare('INSERT INTO entities(owner_id,id,kind,revision,deleted,body) SELECT id,?,?,revision,?,? FROM owners WHERE id=? AND write_guard=? ON CONFLICT(owner_id,id) DO UPDATE SET kind=excluded.kind,revision=excluded.revision,deleted=excluded.deleted,body=excluded.body').bind(change.id,change.kind,change.deleted?1:0,JSON.stringify(change.data),ownerId,guard)),
    ];
    const results=await this.db.batch(statements);
    if(results[0].meta.changes===1)return {ok:true,revision:mutation.baseRevision+1};
    // The same request may have committed between our read and the transaction.
    const concurrent=await receipt();if(concurrent){if(concurrent.payload_hash!==payloadHash)throw new HttpError(409,'operation_reused');return {ok:true,revision:concurrent.revision};}
    const current=await this.snapshot(ownerId);return {ok:false,revision:current.revision,conflict:current.entities};
  }
  async restore(ownerId:string,input:unknown):Promise<CommitResult>{
    const mutation=validateMutation(input,2000),payloadHash=await digest(canonical(mutation));
    const receipt=()=>this.db.prepare('SELECT revision,payload_hash FROM operations WHERE owner_id=? AND op_id=?').bind(ownerId,mutation.opId).first<{revision:number;payload_hash:string}>();
    const prior=await receipt();if(prior){if(prior.payload_hash!==payloadHash)throw new HttpError(409,'operation_reused');return {ok:true,revision:prior.revision};}
    const before=await this.snapshot(ownerId);
    if(before.revision!==mutation.baseRevision)return {ok:false,revision:before.revision,conflict:before.entities};
    // Never replace a state that the bounded rollback protocol could not recover.
    try{await exportSnapshot({ownerId,revision:before.revision,entities:before.entities});}catch{throw new HttpError(413,'current_backup_too_large');}
    const guard=crypto.randomUUID(),guarded='SELECT 1 FROM owners WHERE id=? AND write_guard=?';
    // Bulk JSON bindings keep the free invocation below 50 D1 queries, even at the file limit.
    const chunks:string[]=[];let rows:Entity[]=[],size=2;for(const e of mutation.changes){const n=new TextEncoder().encode(JSON.stringify(e)).length;if(size+n>180000&&rows.length){chunks.push(JSON.stringify(rows));rows=[];size=2;}rows.push(e);size+=n+1;}if(rows.length)chunks.push(JSON.stringify(rows));
    const statements=[
      this.db.prepare('UPDATE owners SET revision=revision+1,min_revision=revision+1,write_guard=? WHERE id=? AND revision=? AND NOT EXISTS(SELECT 1 FROM operations WHERE owner_id=? AND op_id=?)').bind(guard,ownerId,mutation.baseRevision,ownerId,mutation.opId),
      this.db.prepare('INSERT INTO operations SELECT id,?,?,revision FROM owners WHERE id=? AND write_guard=?').bind(mutation.opId,payloadHash,ownerId,guard),
      this.db.prepare('DELETE FROM restore_backup_entities WHERE owner_id=? AND EXISTS('+guarded+')').bind(ownerId,ownerId,guard),
      this.db.prepare('INSERT INTO restore_backup_entities SELECT * FROM entities WHERE owner_id=? AND EXISTS('+guarded+')').bind(ownerId,ownerId,guard),
      this.db.prepare('INSERT INTO restore_backups SELECT id,revision-1,? FROM owners WHERE id=? AND write_guard=? ON CONFLICT(owner_id) DO UPDATE SET revision=excluded.revision,created_at=excluded.created_at').bind(Date.now(),ownerId,guard),
      this.db.prepare('DELETE FROM entities WHERE owner_id=? AND EXISTS('+guarded+')').bind(ownerId,ownerId,guard),
      ...chunks.map(chunk=>this.db.prepare("INSERT INTO entities(owner_id,id,kind,revision,deleted,body) SELECT owners.id,json_extract(j.value,'$.id'),json_extract(j.value,'$.kind'),owners.revision,json_extract(j.value,'$.deleted'),j.value -> '$.data' FROM owners,json_each(?) AS j WHERE owners.id=? AND owners.write_guard=?").bind(chunk,ownerId,guard)),
      this.db.prepare('INSERT INTO owner_restore_state SELECT id,1 FROM owners WHERE id=? AND write_guard=? ON CONFLICT(owner_id) DO UPDATE SET epoch=epoch+1').bind(ownerId,guard),
      this.db.prepare('INSERT INTO reminder_outbox(owner_id,revision,created_at) SELECT id,revision,? FROM owners WHERE id=? AND write_guard=?').bind(Date.now(),ownerId,guard),
    ];
    const results=await this.db.batch(statements);if(results[0].meta.changes===1)return {ok:true,revision:mutation.baseRevision+1};
    const concurrent=await receipt();if(concurrent){if(concurrent.payload_hash!==payloadHash)throw new HttpError(409,'operation_reused');return {ok:true,revision:concurrent.revision};}
    const current=await this.snapshot(ownerId);return {ok:false,revision:current.revision,conflict:current.entities};
  }
  async reserve(ownerId:string){
    const [meta,rows]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT revision,created_at FROM restore_backups WHERE owner_id=?').bind(ownerId),
      this.db.prepare('SELECT id,kind,revision,deleted,body FROM restore_backup_entities WHERE owner_id=? ORDER BY id').bind(ownerId),
    ]);return {available:meta.results.length>0,...meta.results[0],entities:(rows.results as Row[]).map(entity)};
  }
}
