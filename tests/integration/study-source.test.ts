import {beforeEach,afterEach,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {runtime,type TestRuntime} from '../fixtures/runtime';
import type {Entity} from '../../src/domain/contracts';
import {BOOK_ID} from '../../src/features/study/types';
let app:TestRuntime,client:ReturnType<TestRuntime['client']>,requests:string[],fail:boolean;
const schedule=readFileSync('tests/fixtures/study.html','utf8'),deadlines=readFileSync('tests/fixtures/deadlines.html','utf8');
beforeEach(async()=>{requests=[];fail=false;app=await runtime({outbound:async request=>{requests.push(request.url);return new Response(fail?'unavailable':request.url.includes('gid=1610240192')?deadlines:schedule,{status:fail?503:200,headers:{'content-type':'text/html'}});}});client=app.client();await app.enroll(client);});
afterEach(async()=>{await app?.close();});
const revision=async()=>(await client.request<{revision:number}>('GET','/api/snapshot')).body.revision;
const snapshot=async()=>(await client.request<{entities:Entity[]}>('GET','/api/snapshot')).body.entities;
it('отказывает анониму, fetch читает только две закреплённые вкладки без cookie и ключей',async()=>{
  expect((await app.client().request('POST','/api/study/refresh',{})).status).toBe(401);
  const result=await client.request('POST','/api/study/refresh',{});expect(result.status).toBe(200);expect(requests).toHaveLength(2);
  expect(requests.every(url=>url.startsWith(`https://docs.google.com/spreadsheets/d/${BOOK_ID}/htmlview/sheet?`))).toBe(true);
  expect((await snapshot()).filter(e=>e.kind==='source-event')).toHaveLength(7);
});
it('первый импорт применяет подтверждённый час остатка лабораторной и60минут маркетинга, затем сохраняет сдачу',async()=>{
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});const before=await snapshot();const lab=before.find(e=>e.kind==='homework'&&(e.data as Record<string,unknown>).kind==='laboratory')!;
  expect(lab.data).toMatchObject({submitted:false,remainingMinutes:60,progressPercent:50});
  expect((await client.request('POST','/api/study/homework',{sourceId:lab.id,status:'submitted',baseRevision:await revision()})).status).toBe(200);
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});const after=await snapshot();expect(after.find(e=>e.id===lab.id)?.data).toMatchObject({submitted:true});
  expect(after.filter(e=>e.kind==='task'&&(e.data as Record<string,unknown>).sourceRef&&((e.data as Record<string,unknown>).sourceRef as Record<string,unknown>).id===lab.id).every(e=>(e.data as Record<string,unknown>).state==='submitted')).toBe(true);
});
it('повтор не дублирует события, недоступный источник сохраняет последний успешный снимок',async()=>{
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});const before=await snapshot();
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});expect((await snapshot()).filter(e=>e.kind==='source-event').length).toBe(before.filter(e=>e.kind==='source-event').length);
  fail=true;const result=await client.request('POST','/api/study/refresh',{});expect(result.status).toBe(200);
  const after=await snapshot();expect(after.filter(e=>e.kind==='source-event')).toEqual(before.filter(e=>e.kind==='source-event'));
  expect(after.find(e=>e.id==='study-status')?.data).toMatchObject({error:'source_unavailable'});
});
it('не принимает произвольный адрес источника и не заменяет данные страницей входа',async()=>{
  expect((await client.request('POST','/api/study/refresh',{url:'https://example.test/private'})).status).toBe(400);
  const result=await client.request('POST','/api/study/import',{format:'html',schedule:'<html>Войдите</html>',deadlines});expect(result.status).toBe(422);expect((await snapshot()).filter(e=>e.kind==='source-event')).toHaveLength(0);
});
it('личная ссылка на запись обновляет задачу и сохраняется после повторного импорта',async()=>{
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});const event=(await snapshot()).find(e=>e.kind==='source-event'&&(e.data as Record<string,unknown>).kind==='lecture')!;
  expect((await client.request('POST','/api/study/recording',{sourceId:event.id,url:'https://example.test/record',date:'2026-11-17',baseRevision:await revision()})).status).toBe(200);
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});expect((await snapshot()).find(e=>e.id==='replay:'+event.id)?.data).toMatchObject({recordingUrl:'https://example.test/record'});
});
it('частые открытия не вызывают повторный fetch, почасовой alarm хранится устойчиво',async()=>{
  await client.request('POST','/api/study/refresh',{});await client.request('POST','/api/study/refresh',{reason:'open'});expect(requests).toHaveLength(2);
  const status=(await client.request<{nextCheck:number}>('GET','/api/study/status')).body;expect(status.nextCheck).toBeGreaterThan(Date.now()+3500000);await app.mf.unsafeEvictDurableObject('tracker-tests','OwnerService',{name:'single-owner'});expect((await client.request('GET','/api/study/status')).body).toMatchObject({nextCheck:status.nextCheck});
});
it('выбор оставить прежний неоднозначный слот не включается обратно при том же снимке',async()=>{
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});
  await client.request('POST','/api/study/import',{format:'html',schedule:schedule.replace('18:10-19:30 <a href="https://example.test/seminar-a">','16:20-17:40<br>18:10-19:30 <a href="https://example.test/seminar-a">'),deadlines});
  const target=(await snapshot()).find(e=>e.kind==='source-event'&&(e.data as Record<string,unknown>).proposed)!;
  expect((await client.request('POST','/api/study/review',{sourceId:target.id,choice:'keep',baseRevision:await revision()})).status).toBe(200);
  expect((await snapshot()).find(e=>e.id===target.id)?.data).toMatchObject({sourceReview:false});
});
it('сдвиг времени источника создаёт внутреннее сообщение с прежним и новым временем',async()=>{
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});
  await client.request('POST','/api/study/import',{format:'html',schedule:schedule.replace('18:10-19:30 <a href="https://www.google.com','18:10-19:35 <a href="https://www.google.com'),deadlines});
  const status=(await snapshot()).find(e=>e.id==='study-status')!.data as {recentChanges:{before:string;after:string}[]};expect(status.recentChanges[0].before).toContain('19:30');expect(status.recentChanges[0].after).toContain('19:35');
});
it('ошибка атомарного импорта не публикует новый источник через последующую отметку ДЗ',async()=>{
  await client.request('POST','/api/study/import',{format:'html',schedule,deadlines});
  await app.db.exec("CREATE TRIGGER reject_study_change BEFORE UPDATE OF body ON entities WHEN NEW.kind='source-event' AND json_extract(NEW.body,'$.starts')='18:20' BEGIN SELECT RAISE(ABORT,'test_failure'); END");
  const failed=await client.request('POST','/api/study/import',{format:'html',schedule:schedule.replace('18:10-19:30','18:20-19:40'),deadlines});expect(failed.status).toBeGreaterThanOrEqual(500);
  await app.db.exec('DROP TRIGGER reject_study_change');
  const lab=(await snapshot()).find(e=>e.kind==='homework'&&(e.data as Record<string,unknown>).kind==='laboratory')!;
  expect((await client.request('POST','/api/study/homework',{sourceId:lab.id,status:'submitted',baseRevision:await revision()})).status).toBe(200);
  const events=(await snapshot()).filter(e=>e.kind==='source-event');expect(events.some(e=>(e.data as Record<string,unknown>).starts==='18:20')).toBe(false);
  await app.mf.unsafeEvictDurableObject('tracker-tests','OwnerService',{name:'single-owner'});
  expect((await client.request('POST','/api/study/homework',{sourceId:lab.id,status:'not-submitted',remainingMinutes:60,baseRevision:await revision()})).status).toBe(200);
  expect((await snapshot()).find(e=>e.id==='study-snapshot')?.data).toMatchObject({recognized:true});
});
