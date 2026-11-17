import {beforeEach,afterEach,it,expect} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import type {PublicKeyCredentialRequestOptionsJSON} from '@simplewebauthn/server';
import {runtime,type TestRuntime} from '../fixtures/runtime';
import type {Entity,Mutation,CommitResult} from '../../src/domain/contracts';
import {LocalDatabase} from '../../src/features/sync/db';
import {SyncClient,SyncTransportError,type SyncTransport,type Snapshot} from '../../src/features/sync/client';
import {exportSnapshot} from '../../src/features/export/json';
let app:TestRuntime,a:SyncClient,b:SyncClient,dbA:LocalDatabase,dbB:LocalDatabase,owner:string;
let networkA:{online:boolean;loseReply:boolean},networkB:{online:boolean;loseReply:boolean};
let factoryA:IDBFactory;
let serverA:ReturnType<TestRuntime['client']>;
function bridge(c:ReturnType<TestRuntime['client']>,network:{online:boolean;loseReply:boolean}):SyncTransport{
  async function call<T>(method:string,path:string,body?:unknown):Promise<T>{
    if(!network.online)throw new TypeError('offline');const r=await c.request<T>(method,path,body);
    if(r.status>=400&&!(r.status===409&&r.body&&typeof r.body==='object'&&'ok' in r.body))throw new SyncTransportError(r.status,'server_error');return r.body;
  }
  return {snapshot:()=>call<Snapshot>('GET','/api/snapshot'),changes:cursor=>call<Snapshot>('GET','/api/changes?cursor='+cursor),commit:async m=>{const r=await call<CommitResult>('POST','/api/commit',m);if(network.loseReply){network.loseReply=false;throw new TypeError('response lost after server commit');}return r;}};
}
const task=(title='Задача',deleted=false):Entity=>({id:'task-a',kind:'task',revision:0,deleted,data:{title,minutes:30}});
const operation=(opId:string,baseRevision:number,change=task()):Mutation=>({opId,baseRevision,changes:[change]});
beforeEach(async()=>{
  app=await runtime();serverA=app.client();const enrollment=await app.enroll(serverA);owner=enrollment.ownerId;
  const serverB=app.client(),options=await serverB.request<{options:PublicKeyCredentialRequestOptionsJSON}>('POST','/auth/login/options',{});
  const verified=await serverB.request('POST','/auth/login/verify',{response:enrollment.key.authenticate(options.body.options.challenge)});expect(verified.status).toBe(200);
  networkA={online:true,loseReply:false};networkB={online:true,loseReply:false};
  factoryA=new IDBFactory();dbA=new LocalDatabase(owner,{indexedDB:factoryA});dbB=new LocalDatabase(owner,{indexedDB:new IDBFactory()});
  a=new SyncClient(dbA,bridge(serverA,networkA));b=new SyncClient(dbB,bridge(serverB,networkB));await a.syncOnce();await b.syncOnce();
});
afterEach(async()=>{a?.stop();b?.stop();await dbA?.close();await dbB?.close();if(app)await app.close();});
it('изменение A становится данными B через настоящий сервер',async()=>{
  await a.enqueue(operation('a-create',0));expect((await dbA.read()).pending).toHaveLength(1);await a.syncOnce();await b.syncOnce();
  expect((await dbB.read()).entities.find(e=>e.id==='task-a')?.data).toEqual({title:'Задача',minutes:30});expect((await dbA.read()).pending).toHaveLength(0);
});
it('потерянный ответ повторяет тот же opId без второго применения',async()=>{
  await a.enqueue(operation('lost-reply',0));networkA.loseReply=true;await a.syncOnce();expect((await dbA.read()).pending).toHaveLength(1);
  await a.syncOnce();const server=await serverA.request<Snapshot>('GET','/api/snapshot');expect(server.body.revision).toBe(1);expect((await dbA.read()).pending).toHaveLength(0);
});
it('поздний receipt до восстановления не возвращает отсутствующую запись после полного reset',async()=>{
 const old=await serverA.request<Snapshot>('GET','/api/snapshot');await a.enqueue(operation('lost-before-restore',0));networkA.loseReply=true;await a.syncOnce();
 const file=await exportSnapshot({...old.body,ownerId:owner}),stage=await serverA.request<{id:string}>('POST','/api/restore/begin',{});await serverA.request('POST','/api/restore/chunk',{id:stage.body.id,index:0,text:JSON.stringify(file)});
 expect((await serverA.request('POST','/api/restore/apply',{id:stage.body.id,baseRevision:1})).status).toBe(200);
 await a.syncOnce();const state=await dbA.read();expect(state.revision).toBe(2);expect(state.pending).toHaveLength(0);expect(state.entities.some(e=>e.id==='task-a')).toBe(false);expect(a.status).toBe('synced');
});
it('отсутствие сети сохраняет очередь после повторного открытия IndexedDB',async()=>{
  const factory=new IDBFactory(),db=new LocalDatabase(owner,{indexedDB:factory}),client=new SyncClient(db,bridge(serverA,networkA));await client.syncOnce();networkA.online=false;await client.enqueue(operation('offline',0));await client.syncOnce();client.stop();await db.close();
  const reopened=new LocalDatabase(owner,{indexedDB:factory});expect((await reopened.read()).pending[0].mutation.opId).toBe('offline');expect((await reopened.read()).entities.find(e=>e.id==='task-a')?.deleted).toBe(false);
  networkA.online=true;const restored=new SyncClient(reopened,bridge(serverA,networkA));await restored.syncOnce();expect((await reopened.read()).pending).toHaveLength(0);restored.stop();await reopened.close();
});
it('устаревшее устройство сохраняет оба варианта и не оживляет удалённое',async()=>{
  await a.enqueue(operation('create',0));await a.syncOnce();await b.syncOnce();networkB.online=false;
  await b.enqueue(operation('stale-edit',1,task('Локальная версия')));await a.enqueue(operation('delete',1,task('Задача',true)));await a.syncOnce();networkB.online=true;
  const result=await b.syncOnce();expect(result.conflicts).toHaveLength(1);const pending=(await dbB.read()).pending[0];expect(pending.status).toBe('conflict');expect(pending.remote?.find(e=>e.id==='task-a')?.deleted).toBe(true);expect(pending.mutation.changes[0].data).toEqual({title:'Локальная версия',minutes:30});
  await b.resolve(pending.mutation.opId,'server');await b.syncOnce();expect((await dbB.read()).entities.find(e=>e.id==='task-a')?.deleted).toBe(true);
});
it('более поздняя офлайн-операция не обходит конфликт и не восстанавливает удалённое',async()=>{
  await a.enqueue(operation('create',0));await a.syncOnce();await b.syncOnce();
  await b.enqueue(operation('stale-one',1,task('Первая правка')));await b.enqueue(operation('stale-two',2,task('Вторая правка')));
  await a.enqueue(operation('delete',1,task('Задача',true)));await a.syncOnce();await b.syncOnce();
  await b.resolve('stale-one','server');await b.syncOnce();const state=await dbB.read();expect(state.pending).toHaveLength(1);expect(state.pending[0].status).toBe('conflict');
  const server=await serverA.request<Snapshot>('GET','/api/snapshot');expect(server.body.entities.find(e=>e.id==='task-a')?.deleted).toBe(true);
  await b.resolve('stale-two','server');await b.syncOnce();expect((await dbB.read()).pending).toHaveLength(0);
});
it('снимок после устаревшего cursor сохраняет неотправленную правку',async()=>{
  await b.enqueue(operation('offline-local',0,task('Нужно сохранить')));
  await a.enqueue(operation('remote-create',0));await a.syncOnce();await a.enqueue(operation('remote-delete',1,task('Задача',true)));await a.syncOnce();await app.db.prepare('UPDATE owners SET min_revision=2').run();
  await b.syncOnce();const state=await dbB.read();expect(state.pending[0].mutation.opId).toBe('offline-local');expect(state.pending[0].status).toBe('conflict');expect(state.pending[0].mutation.changes[0].data).toEqual({title:'Нужно сохранить',minutes:30});
});
it('явный выбор локального варианта создаёт новую операцию и сохраняет историю конфликта',async()=>{
  await a.enqueue(operation('create',0));await a.syncOnce();await b.syncOnce();await b.enqueue(operation('old',1,task('Мой выбор')));
  await a.enqueue(operation('remote-edit',1,task('Серверная версия')));await a.syncOnce();await b.syncOnce();await b.resolve('old','local');
  const state=await dbB.read();expect(state.pending[0].mutation.opId).not.toBe('old');expect(state.pending[0].mutation.baseRevision).toBe(2);expect(state.history).toHaveLength(1);
  await b.syncOnce();await a.syncOnce();expect((await dbA.read()).entities.find(e=>e.id==='task-a')?.data).toEqual({title:'Мой выбор',minutes:30});
});
it('401 блокирует обмен и не теряет несданную очередь; явный выход очищает устройство',async()=>{
  await a.enqueue(operation('unsent',0));await serverA.request('POST','/auth/logout',{});await expect(a.syncOnce()).rejects.toMatchObject({status:401});expect((await dbA.read()).pending).toHaveLength(1);
  a.stop();await dbA.destroy();const other=new LocalDatabase('another-owner',{indexedDB:new IDBFactory()});expect((await other.read()).entities).toHaveLength(0);await other.close();
});
it('сохранение в конце текущего обмена не теряет запрос немедленной синхронизации',async()=>{
  const transport=bridge(serverA,networkA);let calls=0,ready!:()=>void,release!:()=>void;
  const reached=new Promise<void>(r=>{ready=r;}),gate=new Promise<void>(r=>{release=r;});
  const racing=new SyncClient(dbA,{...transport,changes:async cursor=>{const s=await transport.changes(cursor);if(++calls===2){ready();await gate;}return s;}});
  const first=racing.syncOnce();await reached;await racing.enqueue(operation('during-sync',0));const again=racing.syncOnce();release();await first;await again;
  const deadline=Date.now()+1500;while((await dbA.read()).pending.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  expect((await dbA.read()).pending).toHaveLength(0);racing.stop();
});
it.each(['create','complete','delete'])('подтверждённое %s остаётся офлайн после ошибки финального чтения и перезапуска',async kind=>{
  if(kind!=='create'){await a.enqueue(operation('initial',0));await a.syncOnce();}
  const state=await dbA.read(),transport=bridge(serverA,networkA);let committed=false;
  const interrupted=new SyncClient(dbA,{...transport,commit:async m=>{const receipt=await transport.commit(m);committed=true;return receipt;},changes:cursor=>{if(committed)throw new TypeError('connection lost');return transport.changes(cursor);}});
  const change=kind==='delete'?task('Задача',true):kind==='complete'?{...task(),data:{title:'Задача',state:'done'}}:task();
  await interrupted.enqueue(operation('confirmed',state.revision,change));await interrupted.syncOnce();
  const local=await dbA.read();expect(local.pending).toHaveLength(0);expect(local.entities.find(e=>e.id==='task-a')).toMatchObject({...change,revision:state.revision+1});
  interrupted.stop();await dbA.close();const reopened=new LocalDatabase(owner,{indexedDB:factoryA});
  expect((await reopened.read()).entities.find(e=>e.id==='task-a')).toMatchObject({...change,revision:state.revision+1});await reopened.close();
});
it('выбор старого конфликта не разрешает перезаписать новое удаление',async()=>{
  await a.enqueue(operation('create',0));await a.syncOnce();await b.syncOnce();await b.enqueue(operation('old-choice',1,task('Мой вариант')));
  await a.enqueue(operation('edit',1,task('Версия 2')));await a.syncOnce();await b.syncOnce();
  expect((await dbB.read()).pending[0].remoteRevision).toBe(2);
  await a.enqueue(operation('new-delete',2,task('Версия 2',true)));await a.syncOnce();await b.syncOnce();
  await b.resolve('old-choice','local');await b.syncOnce();
  expect((await dbB.read()).pending[0].status).toBe('conflict');
  const server=await serverA.request<Snapshot>('GET','/api/snapshot');expect(server.body.entities.find(e=>e.id==='task-a')?.deleted).toBe(true);
  const refreshed=(await dbB.read()).pending[0];await expect(b.resolve(refreshed.mutation.opId,'local',2)).rejects.toThrow('stale_conflict');
});
it('старый экран во второй вкладке общего IndexedDB не воскрешает удалённую задачу',async()=>{
  const factory=new IDBFactory(),first=new LocalDatabase(owner,{indexedDB:factory}),second=new LocalDatabase(owner,{indexedDB:factory});
  const one=new SyncClient(first,bridge(serverA,networkA)),two=new SyncClient(second,bridge(serverA,networkA));
  await one.syncOnce();await one.enqueue(operation('shared-create',0));await one.syncOnce();const viewed=await second.read();
  await one.enqueue(operation('shared-delete',1,task('Задача',true)));await one.syncOnce();
  await second.appendChanges([{...viewed.entities.find(e=>e.id==='task-a')!,data:{title:'Старый экран',state:'done'}}],viewed.revision);
  await two.syncOnce();expect((await second.read()).pending[0].status).toBe('conflict');
  const server=await serverA.request<Snapshot>('GET','/api/snapshot');expect(server.body.entities.find(e=>e.id==='task-a')?.deleted).toBe(true);
  one.stop();two.stop();await first.close();await second.close();
});
it('выход не удаляет непроверенную очередь другой вкладки и запрещает старым вкладкам новые записи',async()=>{
  const factory=new IDBFactory(),first=new LocalDatabase(owner,{indexedDB:factory,sessionExpires:100}),second=new LocalDatabase(owner,{indexedDB:factory,sessionExpires:100});
  const approved=(await first.read()).pending.map(p=>p.mutation.opId);await second.enqueue(operation('concurrent-edit',0));
  await expect(first.clearForLogout(approved)).rejects.toThrow('pending_changed');expect((await second.read()).pending).toHaveLength(1);
  await first.clearForLogout(['concurrent-edit']);await expect(second.enqueue(operation('after-logout',0))).rejects.toThrow('signed_out');await second.close();
  const renewed=new LocalDatabase(owner,{indexedDB:factory,sessionExpires:101});expect((await renewed.read()).entities).toHaveLength(0);await renewed.enqueue(operation('new-session',0));await renewed.close();
});
it('повтор старого подтверждения не откатывает более новое удаление в кеше',async()=>{
  await a.enqueue(operation('lost-create',0));networkA.loseReply=true;await a.syncOnce();
  await serverA.request('POST','/api/commit',operation('later-delete',1,task('Задача',true)));
  await a.syncOnce();const state=await dbA.read();expect(state.revision).toBe(2);expect(state.pending).toHaveLength(0);expect(state.entities.find(e=>e.id==='task-a')?.deleted).toBe(true);
});
