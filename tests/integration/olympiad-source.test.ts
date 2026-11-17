import {it,expect} from 'vitest';
import {runtime} from '../fixtures/runtime';
import {officialFixture} from '../fixtures/olympiads-source';
import type {Catalog} from '../../src/features/olympiads/catalog';
import type {Entity,Profile} from '../../src/domain/contracts';
import {object} from '../../src/features/planner/persistence';
import {attemptId,prepareAttempt} from '../../src/features/olympiads/model';
it('защищённая свежая проверка инициализирует12 статусов, ограничивает повтор и сохраняет данные при ошибке',async()=>{
 let calls=0,bad=false;const fixture=officialFixture();
 const app=await runtime({entryPoint:'tests/fixtures/olympiads-worker.ts',outbound:async request=>{calls++;const url=new URL(request.url);expect(['yandex.ru','admin.profi.yandex.ru']).toContain(url.hostname);return url.hostname==='admin.profi.yandex.ru'?new Response(bad?'not pdf':'%PDF-1.4 synthetic olympiad specification\n',{headers:{'content-type':'application/pdf'}}):new Response(url.pathname.endsWith('/timetable')?fixture.timetable:fixture.materials,{headers:{'content-type':'text/html'}});}});
 try{const client=app.client();expect((await client.request('POST','/api/olympiads/refresh',{})).status).toBe(401);expect(calls).toBe(0);await app.enroll(client);
 expect((await client.request('POST','/api/olympiads/refresh',{})).status).toBe(200);let snapshot=(await client.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 expect(snapshot.entities.filter(e=>e.kind==='olympiad-attempt')).toHaveLength(12);expect(snapshot.entities.filter(e=>e.kind==='olympiad-attempt').every(e=>object(e.data).participation==='not-started')).toBe(true);expect(calls).toBe(14);
 await client.request('POST','/api/olympiads/refresh',{});expect(calls).toBe(14);
 const previous=object(snapshot.entities.find(e=>e.id==='olympiad-source')!.data).lastSuccessful;
 const attempt=snapshot.entities.find(e=>e.id===attemptId('ai'))!;await client.request('POST','/api/commit',{opId:'status-unknown',baseRevision:snapshot.revision,changes:[{...attempt,data:{...object(attempt.data),participation:'unknown'}}]});
 await (await app.mf.getBindings<{OWNER:{getByName(name:string):{resetSourceThrottle():Promise<void>}}}>()).OWNER.getByName('single-owner').resetSourceThrottle();bad=true;
 await client.request('POST','/api/olympiads/refresh',{});snapshot=(await client.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 expect(object(snapshot.entities.find(e=>e.id==='olympiad-source')!.data)).toMatchObject({status:'error',lastSuccessful:previous});expect(object(snapshot.entities.find(e=>e.id===attemptId('ai'))!.data).participation).toBe('unknown');
 expect((await client.request('POST','/api/olympiads/refresh',{url:'https://127.0.0.1/'})).status).toBe(400);
 }finally{await app.close();}
});
it('изменённое официальное окно требует пересмотреть план, отменяет старое напоминание и не меняет личные итоги',async()=>{
 const fixture=officialFixture();let changed=false;
 const app=await runtime({entryPoint:'tests/fixtures/olympiads-worker.ts',outbound:async request=>{const url=new URL(request.url);let body=fixture.timetable;if(changed)body=body.replace(/(<details id="product_management">[\s\S]*?)23 ноября/,(_match,prefix)=>prefix+'24 ноября');return url.hostname==='admin.profi.yandex.ru'?new Response('%PDF-1.4 synthetic olympiad specification\n',{headers:{'content-type':'application/pdf'}}):new Response(url.pathname.endsWith('/timetable')?body:fixture.materials,{headers:{'content-type':'text/html'}});}});
 try{const client=app.client();await app.enroll(client);await client.request('POST','/api/olympiads/refresh',{});let snapshot=(await client.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 const profile=object(snapshot.entities.find(e=>e.id==='profile')!.data) as unknown as Profile,catalog=snapshot.entities.find(e=>e.id==='olympiad-catalog')!.data as unknown as Catalog;
 const changes=prepareAttempt(snapshot.entities,profile,catalog,'product_management','2026-11-23T16:00:00Z',null,new Date().toISOString());expect((await client.request('POST','/api/commit',{opId:'planned-attempt',baseRevision:snapshot.revision,changes})).status).toBe(200);
 await (await app.mf.getBindings<{OWNER:{getByName(name:string):{resetSourceThrottle():Promise<void>}}}>()).OWNER.getByName('single-owner').resetSourceThrottle();changed=true;await client.request('POST','/api/olympiads/refresh',{});
 snapshot=(await client.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;expect(object(snapshot.entities.find(e=>e.id===attemptId('product_management'))!.data)).toMatchObject({status:'needs-review',participation:'not-started'});
 expect(object(snapshot.entities.find(e=>e.kind==='task'&&object(e.data).olympiadId==='product_management')!.data).blockedReason).toBe('not-applicable');
 }finally{await app.close();}
});

it('изменившийся PDF останавливает запланированные попытки, сохраняя последний каталог и личные результаты',async()=>{
 const fixture=officialFixture();let changed=false;
 const app=await runtime({entryPoint:'tests/fixtures/olympiads-worker.ts',outbound:async request=>{const url=new URL(request.url);return url.hostname==='admin.profi.yandex.ru'?new Response('%PDF-1.4 synthetic olympiad specification\n'+(changed?'changed':'')):new Response(url.pathname.endsWith('/timetable')?fixture.timetable:fixture.materials,{headers:{'content-type':'text/html'}});}});
 try{const client=app.client();await app.enroll(client);await client.request('POST','/api/olympiads/refresh',{});let snapshot=(await client.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 const profile=snapshot.entities.find(e=>e.id==='profile')!.data as unknown as Profile,catalog=snapshot.entities.find(e=>e.id==='olympiad-catalog')!.data as unknown as Catalog;
 const changes=prepareAttempt(snapshot.entities,profile,catalog,'product_management','2026-11-23T16:00:00Z',null,new Date().toISOString());await client.request('POST','/api/commit',{opId:'before-pdf-change',baseRevision:snapshot.revision,changes});
 await (await app.mf.getBindings<{OWNER:{getByName(name:string):{resetSourceThrottle():Promise<void>}}}>()).OWNER.getByName('single-owner').resetSourceThrottle();changed=true;await client.request('POST','/api/olympiads/refresh',{});
 snapshot=(await client.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;expect(object(snapshot.entities.find(e=>e.id==='olympiad-source')!.data).status).toBe('review');expect(object(snapshot.entities.find(e=>e.id===attemptId('product_management'))!.data).status).toBe('needs-review');expect(snapshot.entities.find(e=>e.id==='olympiad-catalog')!.data).toEqual(catalog);
 }finally{await app.close();}
});
