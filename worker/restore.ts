import {MAX_BACKUP_BYTES,validateSnapshot} from '../src/features/export/json';
import {readPlan} from '../src/features/planner/persistence';
import {HttpError,type Reply} from './auth';
import {Store,validateMutation} from './store';
type Stage={id:string;owner:string;expires:number;transfer:number;result:string|null;basis:number|null};
const reply=(body:unknown,status=200):Reply=>({status,body:JSON.stringify(body)});
export class RestoreService{
 constructor(private db:D1Database,private storage:DurableObjectStorage){storage.sql.exec('CREATE TABLE IF NOT EXISTS restore_stages(id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL,transfer INTEGER NOT NULL,result TEXT,basis INTEGER); CREATE TABLE IF NOT EXISTS restore_chunks(stage TEXT NOT NULL,n INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(stage,n));');}
 async handle(owner:string,path:string,body:Record<string,unknown>):Promise<Reply>{
  const store=new Store(this.db);
  this.storage.sql.exec('DELETE FROM restore_chunks WHERE stage IN (SELECT id FROM restore_stages WHERE expires<?)',Date.now());this.storage.sql.exec('DELETE FROM restore_stages WHERE expires<?',Date.now());
  if(path==='/api/restore/status'){const {entities:_,...info}=await store.reserve(owner);return reply(info);}
  if(path==='/api/restore/rollback'){
   if(typeof body.opId!=='string'||!/^[\w:-]{1,80}$/.test(body.opId))throw new HttpError(400,'invalid_operation');
   const id='rollback:'+body.opId,stage=this.storage.sql.exec<Stage>('SELECT * FROM restore_stages WHERE id=? AND owner=?',id,owner).toArray()[0];
   if(stage?.result){if(stage.basis!==body.baseRevision)throw new HttpError(409,'operation_reused');const result=JSON.parse(stage.result);return reply(result,result.ok?200:409);}
   const reserve=await store.reserve(owner);if(!reserve.available)throw new HttpError(409,'backup_missing');
   // Repeated rollback request must use the original staged entity set, not the swapped reserve.
   const prior=this.storage.sql.exec<{body:string}>('SELECT body FROM restore_chunks WHERE stage=? AND n=-1',id).toArray()[0];
   const payload=prior?JSON.parse(prior.body):{opId:id,baseRevision:body.baseRevision,changes:reserve.entities};validateMutation(payload,2000);
   if(prior&&payload.baseRevision!==body.baseRevision)throw new HttpError(409,'operation_reused');
   if(!prior)this.storage.transactionSync(()=>{this.storage.sql.exec('INSERT INTO restore_stages VALUES(?,?,?,0,NULL,NULL)',id,owner,Date.now()+900000);this.storage.sql.exec('INSERT INTO restore_chunks VALUES(?,-1,?)',id,JSON.stringify(payload));});
   const result=await store.restore(owner,payload);this.storage.sql.exec('UPDATE restore_stages SET result=?,basis=? WHERE id=?',JSON.stringify(result),Number(body.baseRevision),id);return reply(result,result.ok?200:409);
  }
  if(path==='/api/restore/begin'){
   if(this.storage.sql.exec<{n:number}>('SELECT count(*) AS n FROM restore_stages WHERE owner=?',owner).toArray()[0].n>=8)throw new HttpError(429,'restore_upload_limit');
   const id=crypto.randomUUID();this.storage.sql.exec('INSERT INTO restore_stages VALUES(?,?,?,?,NULL,NULL)',id,owner,Date.now()+900000,body.transfer===true?1:0);return reply({id});
  }
  const stage=typeof body.id==='string'?this.storage.sql.exec<Stage>('SELECT * FROM restore_stages WHERE id=? AND owner=?',body.id,owner).toArray()[0]:undefined;if(!stage)throw new HttpError(400,'restore_upload_missing');
  if(path==='/api/restore/chunk'){
   if(stage.result||!Number.isInteger(body.index)||Number(body.index)<0||Number(body.index)>=64||typeof body.text!=='string'||new TextEncoder().encode(body.text).length>192000)throw new HttpError(400,'invalid_restore_chunk');
   const prior=this.storage.sql.exec<{body:string}>('SELECT body FROM restore_chunks WHERE stage=? AND n=?',stage.id,Number(body.index)).toArray()[0];if(prior){if(prior.body!==body.text)throw new HttpError(409,'chunk_changed');return reply({ok:true});}
   const size=this.storage.sql.exec<{n:number}>('SELECT coalesce(sum(length(CAST(body AS BLOB))),0) AS n FROM restore_chunks WHERE stage=?',stage.id).toArray()[0].n;
   if(size+new TextEncoder().encode(body.text).length>MAX_BACKUP_BYTES)throw new HttpError(413,'backup_too_large');this.storage.sql.exec('INSERT INTO restore_chunks VALUES(?,?,?)',stage.id,Number(body.index),body.text);return reply({ok:true});
  }
  if(path!=='/api/restore/apply')throw new HttpError(404,'not_found');
  if(stage.result){if(stage.basis!==body.baseRevision)throw new HttpError(409,'operation_reused');const result=JSON.parse(stage.result);return reply(result,result.ok?200:409);}
  try{
   const chunks=this.storage.sql.exec<{n:number;body:string}>('SELECT n,body FROM restore_chunks WHERE stage=? ORDER BY n',stage.id).toArray();if(chunks.some((c,i)=>c.n!==i))throw Error('missing_chunk');
   const file=await validateSnapshot(JSON.parse(chunks.map(c=>c.body).join('')));if(file.ownerId!==owner&&!stage.transfer)throw Error('foreign_backup');
   const profiles=file.entities.filter(e=>e.kind==='profile'&&!e.deleted);if(profiles.length!==1||profiles[0].id!=='profile')throw Error('profile_missing');
   const payload={opId:'restore:'+stage.id,baseRevision:body.baseRevision,changes:file.entities};validateMutation(payload,2000);readPlan(file.entities);
   const result=await store.restore(owner,payload);this.storage.sql.exec('UPDATE restore_stages SET result=?,basis=? WHERE id=?',JSON.stringify(result),Number(body.baseRevision),stage.id);return reply(result,result.ok?200:409);
  }catch(e){if(e instanceof HttpError)throw e;throw new HttpError(400,'invalid_backup');}
 }
}
