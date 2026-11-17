import {it,expect,beforeEach,afterEach} from 'vitest';
import type {Profile} from '../../src/domain/contracts';
import {runtime,type TestRuntime} from '../fixtures/runtime';
import {exportSnapshot} from '../../src/features/export/json';
import type {Entity} from '../../src/domain/contracts';
let app:TestRuntime,client:ReturnType<TestRuntime['client']>,requests:Request[],provider:number,holdProvider:(()=>Promise<void>)|undefined;
beforeEach(async()=>{requests=[];provider=201;holdProvider=undefined;app=await runtime({entryPoint:'tests/fixtures/push-worker.ts',outbound:async request=>{requests.push(new Request(request.url,{method:request.method,headers:Array.from(request.headers.entries()),body:await request.clone().arrayBuffer()}));const code=provider;if(code===0)await new Promise(resolve=>setTimeout(resolve,11000));await holdProvider?.();return new Response('',{status:code||201,headers:code===302?{location:'https://example.test/private'}:{}});}});client=app.client();await app.enroll(client);
 // Delivery scenarios must not depend on the wall clock. Quiet boundaries have separate tests.
 const {profile}=(await client.request<{profile:Profile}>('GET','/api/profile')).body;
 const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:profile.timezone,hour:'2-digit',hourCycle:'h23'}).format(new Date()));
 const start=(hour+6)%24,quiet={start:String(start).padStart(2,'0')+':00',end:String((start+1)%24).padStart(2,'0')+':00'};
 profile.sleep.normal=quiet;profile.sleep.afterLateSeminar=quiet;
 await app.db.prepare("UPDATE entities SET body=? WHERE id='profile'").bind(JSON.stringify(profile)).run();
});
afterEach(async()=>{await app?.close();});
const sub=async()=>{const keys=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);return {endpoint:'https://web.push.apple.com/test-'+crypto.randomUUID(),expirationTime:null,keys:{p256dh:Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey)).toString('base64url'),auth:Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')}};};
const sql=()=>app.mf.unsafeGetDurableObjectStorage('tracker-tests','OwnerService',{name:'single-owner'});
async function recover(){const env=await app.mf.getBindings<{OWNER:{getByName(name:string):{recover():Promise<void>}}}>();await env.OWNER.getByName('single-owner').recover();}
async function subscribe(c=client){await c.request('GET','/api/push/config');await c.request('POST','/api/push/subscribe',{subscription:await sub()});}
async function dueTest(c=client){const test=await c.request<{id:string}>('POST','/api/push/test',{});expect(test.status).toBe(200);await (await sql()).exec('UPDATE push_jobs SET due=? WHERE id=?',Date.now()-100,test.body.id);return test.body.id;}
async function controlledOwner(){const env=await app.mf.getBindings<{OWNER:{getByName(name:string):{recover():Promise<void>;pauseFinalSnapshot():Promise<void>;pauseReschedule():Promise<void>;waitForPause():Promise<void>;releaseSigning():Promise<void>}}}>();return env.OWNER.getByName('single-owner');}
it('восстановление во время подписи атомарно закрывает старую очередь и gate до повторного включения',async()=>{
 await subscribe();const id=await dueTest(),owner=await controlledOwner();
 const snapshot=await client.request<{revision:number;entities:Entity[]}>('GET','/api/snapshot'),session=await client.request<{ownerId:string}>('GET','/auth/session');
 const file=await exportSnapshot({...snapshot.body,ownerId:session.body.ownerId});
 const opened=await client.request<{id:string}>('POST','/api/restore/begin',{});await client.request('POST','/api/restore/chunk',{id:opened.body.id,index:0,text:JSON.stringify(file)});
 const binding=(await app.mf.getBindings<{OWNER:{getByName(name:string):{pauseSigning():Promise<void>;waitForSigning():Promise<void>;releaseSigning():Promise<void>}}}>()).OWNER.getByName('single-owner');
 await binding.pauseSigning();const sending=recover();await binding.waitForSigning();
 expect((await client.request('POST','/api/restore/apply',{id:opened.body.id,baseRevision:snapshot.body.revision})).status).toBe(200);
 await owner.releaseSigning();await sending;expect(requests).toHaveLength(0);
 expect((await client.request('POST','/api/push/gate',{id})).body).toMatchObject({allowed:false});
 expect((await client.request('GET','/api/push/status')).body).toMatchObject({subscribed:false,reason:'restored'});
 expect((await client.request('POST','/api/push/test',{})).status).toBe(409);
 await subscribe();await dueTest();await recover();expect(requests).toHaveLength(1);
});
it('настройка push требует владельца; выдаёт только публичный VAPID, подписка постоянного устройства',async()=>{
 expect((await app.client().request('GET','/api/push/config')).status).toBe(401);
 const config=await client.request<{publicKey:string}>('GET','/api/push/config');expect(config.status).toBe(200);expect(config.body.publicKey).toMatch(/^[\w-]{87}$/);expect(JSON.stringify(config.body)).not.toContain('privateKey');
 expect((await client.request('POST','/api/push/subscribe',{subscription:await sub()})).status).toBe(200);
 expect((await client.request('GET','/api/push/status')).body).toMatchObject({permission:'granted',subscribed:true});
});
it('отвергает произвольный endpoint и не следует перенаправлению провайдера',async()=>{
 await client.request('GET','/api/push/config');const subscription=await sub();subscription.endpoint='https://example.test/private';expect((await client.request('POST','/api/push/subscribe',{subscription})).status).toBe(400);expect(requests).toHaveLength(0);
});
it('каждая успешная D1-мутация создаёт outbox той же ревизии, повтор не дублирует',async()=>{
 const mutation={opId:'outbox-test',baseRevision:0,changes:[{id:'t',kind:'task',revision:0,deleted:false,data:{title:'Тест',state:'todo',remaining:30}}]};
 expect((await client.request('POST','/api/commit',mutation)).status).toBe(200);expect((await client.request('POST','/api/commit',mutation)).status).toBe(200);
 const rows=await app.db.prepare('SELECT revision FROM reminder_outbox').all();expect(rows.results.map(r=>r.revision)).toEqual([1]);
});
it('запрет разрешения отменяет очередь независимо от основной cookie-сессии',async()=>{
 await client.request('GET','/api/push/config');await client.request('POST','/api/push/subscribe',{subscription:await sub()});
 const test=await client.request('POST','/api/push/test',{});expect(test.status).toBe(200);
 client.jar.delete('__Host-tracker_session');expect((await client.request('POST','/api/push/permission',{permission:'denied'})).status).toBe(200);
 expect((await client.request('POST','/api/push/gate',{id:test.body.id})).body).toMatchObject({allowed:false});
});
it('повторное и конкурентное пробуждение принимает каждую отправку только один раз',async()=>{
 await subscribe();const id=await dueTest();await Promise.all([recover(),recover()]);await recover();expect(requests).toHaveLength(1);
 expect(requests[0].headers.get('content-encoding')).toBe('aes128gcm');expect(Number(requests[0].headers.get('ttl'))).toBeGreaterThan(0);expect((await requests[0].arrayBuffer()).byteLength).toBe(4096);
 expect((await (await sql()).exec('SELECT status FROM push_jobs WHERE id=?',id))[0].status).toBe('accepted');
 expect((await client.request('POST','/api/push/gate',{id})).body).toMatchObject({allowed:true});
 await client.request('POST','/api/push/unsubscribe',{});expect((await client.request('POST','/api/push/gate',{id})).body).toMatchObject({allowed:false});
});
it('две подписки разных push-origin получают отдельные проверяемые VAPID-подписи',async()=>{
 await subscribe();const second=app.client();second.jar.set('__Host-tracker_session',client.jar.get('__Host-tracker_session')!);
 const config=await second.request<{publicKey:string}>('GET','/api/push/config'),subscription=await sub();subscription.endpoint='https://fcm.googleapis.com/test-'+crypto.randomUUID();
 expect((await second.request('POST','/api/push/subscribe',{subscription})).status).toBe(200);
 await dueTest();await dueTest(second);await recover();expect(requests).toHaveLength(2);
 const publicKey=await crypto.subtle.importKey('raw',Buffer.from(config.body.publicKey,'base64url'),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 for(const request of requests){const token=request.headers.get('authorization')!.match(/t=([^,\s]+)/)![1],parts=token.split('.');
  expect(JSON.parse(Buffer.from(parts[1],'base64url').toString()).aud).toBe(new URL(request.url).origin);
  expect(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,Buffer.from(parts[2],'base64url'),new TextEncoder().encode(parts[0]+'.'+parts[1]))).toBe(true);
 }
 expect(new Set(requests.map(r=>new URL(r.url).origin)).size).toBe(2);
});
it('перенаправление pushсервиса не отправляет шифротекст на посторонний адрес',async()=>{
 await subscribe();const id=await dueTest();provider=302;await recover();expect(requests).toHaveLength(1);expect((await (await sql()).exec('SELECT status,reason FROM push_jobs WHERE id=?',id))[0]).toMatchObject({status:'failed',reason:'provider-302'});
});
it('410 удаляет только истёкшую подписку; временный503 повторяется, сетевой исход остаётся неопределённым',async()=>{
 await subscribe();const second=app.client();second.jar.set('__Host-tracker_session',client.jar.get('__Host-tracker_session')!);await subscribe(second);
 const id=await dueTest();provider=503;await recover();expect((await (await sql()).exec('SELECT status FROM push_jobs WHERE id=?',id))[0].status).toBe('queued');
 await (await sql()).exec('UPDATE push_jobs SET due=? WHERE id=?',Date.now()-100,id);provider=410;await recover();expect((await client.request('GET','/api/push/status')).body).toMatchObject({subscribed:false});
 expect((await second.request('GET','/api/push/status')).body).toMatchObject({subscribed:true});
 await subscribe();const unknown=await dueTest();provider=0;await recover();await recover();expect((await (await sql()).exec('SELECT status FROM push_jobs WHERE id=?',unknown))[0].status).toBe('uncertain');
 expect((await client.request('POST','/api/push/gate',{id:unknown})).body).toMatchObject({allowed:true});
});
it('сбой после D1коммита до handoff восстанавливается заранее заведённым alarm без браузера',async()=>{
 await subscribe();const store=await sql();await store.exec("CREATE TRIGGER reject_handoff BEFORE INSERT ON push_jobs BEGIN SELECT RAISE(ABORT,'handoff_failure'); END");
 const deadline=new Date(Date.now()+86400000).toISOString();const result=await client.request('POST','/api/commit',{opId:'crash-window',baseRevision:0,changes:[{id:'h',kind:'homework',revision:0,deleted:false,data:{title:'ДЗ',submitted:false,officialDeadline:deadline}}]});expect(result.status).toBe(500);
 const pending=await app.db.prepare('SELECT revision FROM reminder_outbox WHERE applied_at IS NULL').all();expect(pending.results).toHaveLength(1);
 expect((await client.request('GET','/api/push/status')).body).toHaveProperty('nextWake');
 await expect(recover()).rejects.toThrow();
 expect((await client.request<{nextWake:number}>('GET','/api/push/status')).body.nextWake).toBeGreaterThan(Date.now());
 await store.exec('DROP TRIGGER reject_handoff');await recover();expect((await store.exec('SELECT count(*) AS n FROM push_jobs'))[0].n).toBe(3);
 expect((await app.db.prepare('SELECT count(*) AS n FROM reminder_outbox WHERE applied_at IS NULL').first<{n:number}>())!.n).toBe(0);
 await recover();expect((await store.exec('SELECT count(*) AS n FROM push_jobs'))[0].n).toBe(3);
});
it('отмена подписки во время настоящей криптографической подготовки исключает fetch',async()=>{
 await subscribe();await dueTest();const env=await app.mf.getBindings<{OWNER:{getByName(name:string):{recover():Promise<void>;pauseSigning():Promise<void>;waitForSigning():Promise<void>;releaseSigning():Promise<void>}}}>(),owner=env.OWNER.getByName('single-owner');
 await owner.pauseSigning();const sending=owner.recover();await owner.waitForSigning();
 await client.request('POST','/api/push/unsubscribe',{});await owner.releaseSigning();await sending;expect(requests).toHaveLength(0);
});
it('истёкшая подготовка восстанавливается, истёкшая отправка остаётся uncertain без повтора',async()=>{
 await subscribe();const first=await dueTest();await (await sql()).exec("UPDATE push_jobs SET status='preparing',lease=? WHERE id=?",Date.now()-1,first);await recover();expect(requests).toHaveLength(1);
 const second=await dueTest();await (await sql()).exec("UPDATE push_jobs SET status='dispatching',lease=? WHERE id=?",Date.now()-1,second);await recover();expect(requests).toHaveLength(1);expect((await (await sql()).exec('SELECT status FROM push_jobs WHERE id=?',second))[0].status).toBe('uncertain');
});
it('первое подключение не отправляет залп прошедших предупреждений72/24/3часа',async()=>{
 await subscribe();await client.request('POST','/api/commit',{opId:'missed-offsets',baseRevision:0,changes:[{id:'h',kind:'homework',revision:0,deleted:false,data:{submitted:false,title:'Скоро срок',officialDeadline:new Date(Date.now()+90*60000).toISOString()}}]});
 await recover();expect(requests).toHaveLength(0);
});
it('сдача ДЗ во время подписи отменяет исходную отправку, старый outbox не возрождает её',async()=>{
 await subscribe();const change={id:'h',kind:'homework',revision:0,deleted:false,data:{submitted:false,title:'ДЗ',officialDeadline:new Date(Date.now()+180*60000-1000).toISOString()}};
 await client.request('POST','/api/commit',{opId:'prepare-hw',baseRevision:0,changes:[change]});
 const env=await app.mf.getBindings<{OWNER:{getByName(name:string):{recover():Promise<void>;pauseSigning():Promise<void>;waitForSigning():Promise<void>;releaseSigning():Promise<void>}}}>(),owner=env.OWNER.getByName('single-owner');
 await owner.pauseSigning();const sending=owner.recover();await owner.waitForSigning();
 expect((await client.request('POST','/api/commit',{opId:'submit-during-sign',baseRevision:1,changes:[{...change,data:{...change.data,submitted:true}}]})).status).toBe(200);
 await owner.releaseSigning();await sending;expect(requests).toHaveLength(0);
 await app.db.prepare('UPDATE reminder_outbox SET applied_at=NULL WHERE revision=1').run();await recover();expect(requests).toHaveLength(0);expect((await (await sql()).exec("SELECT count(*) AS n FROM push_jobs WHERE status='queued'"))[0].n).toBe(0);
});
it('часовая проверка источника не заменяет ближайший alarm уведомления',async()=>{
 await subscribe();const result=await client.request<{due:string}>('POST','/api/push/test',{});await client.request('POST','/api/study/refresh',{});
 expect((await client.request<{nextCheck:number}>('GET','/api/study/status')).body.nextCheck).toBe(Date.parse(result.body.due));
});
it('последний await чтения D1 не позволяет отправку после отзыва устройства',async()=>{
 await subscribe();const id=await dueTest(),owner=await controlledOwner();await owner.pauseFinalSnapshot();const sending=owner.recover();await owner.waitForPause();
 await client.request('POST','/api/push/unsubscribe',{});await owner.releaseSigning();await sending;
 expect(requests).toHaveLength(0);expect((await (await sql()).exec('SELECT status FROM push_jobs WHERE id=?',id))[0].status).toBe('cancelled');
});
it('устаревший расчёт alarm не удаляет новый alarm, поставленный конкурентным запросом',async()=>{
 await subscribe();const owner=await controlledOwner();await owner.pauseReschedule();
 const old=client.request('POST','/api/commit',{opId:'old-reschedule',baseRevision:0,changes:[{id:'t',kind:'task',revision:0,deleted:false,data:{title:'Без плана'}}]});await owner.waitForPause();
 const next=await client.request<{due:string}>('POST','/api/push/test',{});await owner.releaseSigning();expect((await old).status).toBe(200);
 expect((await client.request<{nextWake:number}>('GET','/api/push/status')).body.nextWake).toBe(Date.parse(next.body.due));
});
it('безобидная ревизия ДЗ сохраняет уже отложенное семантическое предупреждение',async()=>{
 await subscribe();const h={id:'h',kind:'homework',revision:0,deleted:false,data:{submitted:false,title:'ДЗ',officialDeadline:new Date(Date.now()+178*60000).toISOString()}};
 await client.request('POST','/api/commit',{opId:'before-title',baseRevision:0,changes:[h]});const due=Date.now()+3600000;
 await (await sql()).exec("UPDATE push_jobs SET status='queued',due=?,reason='quiet' WHERE json_extract(body,'$.offset')=180",due);
 await client.request('POST','/api/commit',{opId:'after-title',baseRevision:1,changes:[{...h,data:{...h.data,title:'ДЗ с уточнением'}}]});
 const queued=await (await sql()).exec("SELECT due,body FROM push_jobs WHERE status='queued'");expect(queued).toHaveLength(1);expect(queued[0].due).toBe(due);expect(JSON.parse(String(queued[0].body)).title).toBe('ДЗ с уточнением');
});
it('410 старого endpoint не удаляет новую подписку того же устройства',async()=>{
 await subscribe();await dueTest();provider=410;let arrived!:()=>void,release!:()=>void;const started=new Promise<void>(r=>{arrived=r;}),waiting=new Promise<void>(r=>{release=r;});holdProvider=async()=>{arrived();await waiting;};
 const sending=recover();await started;expect((await client.request('POST','/api/push/subscribe',{subscription:await sub()})).status).toBe(200);release();await sending;
 expect((await client.request('GET','/api/push/status')).body).toMatchObject({subscribed:true,permission:'granted'});
});
it('тишина, начавшаяся во время подготовки, откладывает актуальное предупреждение до пробуждения',async()=>{
 await subscribe();const h={id:'h',kind:'homework',revision:0,deleted:false,data:{submitted:false,title:'ДЗ',officialDeadline:new Date(Date.now()+180*60000-1000).toISOString()}};
 await client.request('POST','/api/commit',{opId:'quiet-hw',baseRevision:0,changes:[h]});
 const env=await app.mf.getBindings<{OWNER:{getByName(name:string):{recover():Promise<void>;pauseSigning():Promise<void>;waitForSigning():Promise<void>;releaseSigning():Promise<void>}}}>(),owner=env.OWNER.getByName('single-owner');await owner.pauseSigning();const sending=owner.recover();await owner.waitForSigning();
 const {profile}= (await client.request<{profile:Record<string,unknown>}>('GET','/api/profile')).body;
 const sleep=profile.sleep as {normal:{start:string;end:string}},hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:String(profile.timezone),hour:'2-digit',hourCycle:'h23'}).format(new Date()));sleep.normal={start:'00:00',end:hour===23?'23:59':String(hour+1).padStart(2,'0')+':00'};
 await client.request('POST','/api/commit',{opId:'quiet-begins',baseRevision:1,changes:[{id:'profile',kind:'profile',revision:0,deleted:false,data:profile}]});await owner.releaseSigning();await sending;
 expect(requests).toHaveLength(0);const rows=await (await sql()).exec("SELECT status,reason FROM push_jobs WHERE json_extract(body,'$.offset')=180");expect(rows[0]).toMatchObject({status:'queued',reason:'quiet'});
});
