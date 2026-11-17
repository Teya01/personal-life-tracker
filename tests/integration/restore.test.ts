import {it,expect} from 'vitest';
import {runtime} from '../fixtures/runtime';
import {exportSnapshot,canonical,sha256} from '../../src/features/export/json';
import type {Entity} from '../../src/domain/contracts';
it('atomically restores portable entities, rejects invalid/foreign/conflicting imports, repeats and rolls back without losing auth',async()=>{
 const app=await runtime();try{
  const c=app.client(),auth=await app.enroll(c);
  const original=await c.request<{revision:number;entities:Entity[]}>('GET','/api/snapshot');
  const task:Entity={id:'task:one',kind:'task',revision:0,deleted:false,data:{title:'Original',minutes:30,state:'todo'}};
  await c.request('POST','/api/commit',{opId:'seed',baseRevision:original.body.revision,changes:[task]});
  const before=await c.request<{revision:number;entities:Entity[]}>('GET','/api/snapshot');
  const file=await exportSnapshot({ownerId:auth.ownerId,revision:before.body.revision,entities:before.body.entities.map(e=>e.id===task.id?{...e,data:{...task.data as object,title:'Restored',sourceRef:'source:1'}}:e)});
  async function stage(value:unknown,transfer=false){
   const opened=await c.request<{id:string}>('POST','/api/restore/begin',{transfer});expect(opened.status).toBe(200);
   expect((await c.request('POST','/api/restore/chunk',{id:opened.body.id,index:0,text:JSON.stringify(value)})).status).toBe(200);return opened.body.id;
  }
  const bad=await stage({...file,checksum:'0'.repeat(64)});expect((await c.request('POST','/api/restore/apply',{id:bad,baseRevision:before.body.revision})).status).toBe(400);
  const foreign=await exportSnapshot({...file,ownerId:'different-owner'}),foreignId=await stage(foreign);
  expect((await c.request('POST','/api/restore/apply',{id:foreignId,baseRevision:before.body.revision})).status).toBe(400);
  expect((await c.request('GET','/api/snapshot')).body).toEqual(before.body);
  const id=await stage(file),applied=await c.request<{ok:boolean;revision:number}>('POST','/api/restore/apply',{id,baseRevision:before.body.revision});expect(applied.body.ok).toBe(true);
  expect((await c.request('POST','/api/restore/apply',{id,baseRevision:before.body.revision})).body).toEqual(applied.body);
  const after=await c.request<{revision:number;entities:Entity[]}>('GET','/api/snapshot');expect(after.body.entities.find(e=>e.id===task.id)?.data).toMatchObject({title:'Restored',sourceRef:'source:1'});
  expect((await c.request('GET','/api/changes?cursor='+before.body.revision)).status).toBe(410);
  const repeated=await stage(file);expect((await c.request('POST','/api/restore/apply',{id:repeated,baseRevision:before.body.revision})).status).toBe(409);
  expect((await c.request('GET','/api/snapshot')).body).toEqual(after.body);
  expect((await c.request('POST','/api/restore/rollback',{opId:'rollback:one',baseRevision:after.body.revision})).status).toBe(200);
  expect((await c.request('POST','/api/restore/rollback',{opId:'rollback:one',baseRevision:after.body.revision})).status).toBe(200);
  const rolled=await c.request<{entities:Entity[]}>('GET','/api/snapshot');expect(rolled.body.entities.map(e=>({...e,revision:0}))).toEqual(before.body.entities.map(e=>({...e,revision:0})));
  expect((await c.request('GET','/auth/session')).status).toBe(200);
 }finally{await app.close();}
});
it('rejects checksummed malformed history and protected time without replacing data or its reserve',async()=>{
 const app=await runtime();try{const c=app.client(),auth=await app.enroll(c),before=await c.request<{revision:number;entities:Entity[]}>('GET','/api/snapshot'),file=await exportSnapshot({...before.body,ownerId:auth.ownerId});
  for(const bad of [{id:'history:bad',kind:'plan-history',revision:0,deleted:false,data:null},{id:'active-plan',kind:'plan',revision:0,deleted:false,data:{version:1,weekStart:'2026-11-16',createdAt:'2026-11-17T00:00:00Z',historyId:'h',result:{blocks:[],protected:[null],windows:[],unplaced:[],conflicts:[]}}}]){
   const {checksum:_,...body}=file,payload={...body,entities:[...file.entities,bad]},signed={...payload,checksum:await sha256(canonical(payload))},stage=await c.request<{id:string}>('POST','/api/restore/begin',{});await c.request('POST','/api/restore/chunk',{id:stage.body.id,index:0,text:JSON.stringify(signed)});
   expect((await c.request('POST','/api/restore/apply',{id:stage.body.id,baseRevision:0})).status).toBe(400);expect((await c.request('GET','/api/snapshot')).body).toEqual(before.body);expect((await c.request('GET','/api/restore/status')).body).toMatchObject({available:false});
  }
 }finally{await app.close();}
});
it('rolls back the entire SQL batch on failure and restores a large multi-chunk file including JSON scalar types',async()=>{
 const app=await runtime();try{
  const c=app.client(),auth=await app.enroll(c),before=await c.request<{revision:number;entities:Entity[]}>('GET','/api/snapshot');
  const rows:Entity[]=[...before.body.entities,...Array.from({length:1999},(_,i)=>({id:'record:'+i,kind:'note',revision:0,deleted:i===1,data:i<5?[null,true,123,'text',[]][i]:{title:'x'.repeat(600)}} as Entity))];
  const file=await exportSnapshot({ownerId:auth.ownerId,revision:0,entities:rows}),opened=await c.request<{id:string}>('POST','/api/restore/begin',{}),text=JSON.stringify(file);
  for(let start=0,n=0;start<text.length;start+=32000,n++)expect((await c.request('POST','/api/restore/chunk',{id:opened.body.id,index:n,text:text.slice(start,start+32000)})).status).toBe(200);
  await app.db.exec("CREATE TRIGGER fail_restore BEFORE INSERT ON entities WHEN NEW.id='record:100' BEGIN SELECT RAISE(ABORT,'test'); END");
  expect((await c.request('POST','/api/restore/apply',{id:opened.body.id,baseRevision:0})).status).toBe(400);
  expect((await c.request('GET','/api/snapshot')).body).toEqual(before.body);
  expect((await c.request('GET','/api/restore/status')).body).toMatchObject({available:false});
  await app.db.exec('DROP TRIGGER fail_restore');expect((await c.request('POST','/api/restore/apply',{id:opened.body.id,baseRevision:0})).status).toBe(200);
  const after=await c.request<{entities:Entity[]}>('GET','/api/snapshot');expect(after.body.entities).toHaveLength(2000);
  for(let i=0;i<5;i++)expect(after.body.entities.find(e=>e.id==='record:'+i)?.data).toEqual(rows[i+1].data);
  expect((await c.request('POST','/api/restore/rollback',{opId:'large',baseRevision:1})).status).toBe(200);
  expect((await c.request<{entities:Entity[]}>('GET','/api/snapshot')).body.entities).toHaveLength(1);
 }finally{await app.close();}
});
