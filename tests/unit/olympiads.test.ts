import {it,expect} from 'vitest';
import {catalog} from '../../src/features/olympiads/catalog';
import {attemptEnd,lastFullStart,findAttemptSlots} from '../../src/features/olympiads/windows';
import {buildStudyContext,safeChatUrl} from '../../src/features/olympiads/context';
import {createPreparation,prepareAttempt,participationChanges,attemptId,saveStudyResult,studySessions,workId} from '../../src/features/olympiads/model';
import {preparePlan,prepareMove,prepareUndo,prepareProgress,readPlan,object} from '../../src/features/planner/persistence';
import {deriveReminders} from '../../worker/reminders';
import {makeProfile} from '../fixtures/profile';
import type {Entity} from '../../src/domain/contracts';
const profile=makeProfile(),now='2026-11-23T02:00:00Z';
const fresh={...catalog,checkedAt:now};
const byId=(id:string)=>catalog.directions.find(d=>d.id===id)!;
const merge=(a:Entity[],b:Entity[])=>[...new Map([...a,...b].map(e=>[e.id,e])).values()];
const initialized=():Entity[]=>catalog.directions.map(d=>({id:attemptId(d.id),kind:'olympiad-attempt',revision:1,deleted:false,data:{olympiadId:d.id,participation:'not-started',status:'none',confirmedAt:'2026-11-16',title:d.name}} satisfies Entity));
it('сохраняет12 специализированных направлений и две различные продуктовые траектории с основ',()=>{
 expect(catalog.season).toBe('2026/27');expect(catalog.directions).toHaveLength(12);expect(new Set(catalog.directions.map(d=>d.id)).size).toBe(12);
 const priorities=catalog.directions.filter(d=>d.priority);expect(priorities.map(d=>d.id).sort()).toEqual(['ai','innovation','product_management']);
 expect(priorities.every(d=>d.pathway[0].id==='basics'&&d.pathway.length>=4)).toBe(true);expect(byId('social').communities).toEqual([]);expect(byId('business_informatics').communities).toEqual([]);
 expect(catalog.directions.every(d=>d.specification.url.startsWith('https://admin.profi.yandex.ru/')&&d.specification.sha256.length===64&&d.organizer)).toBe(true);
});
it('48/72 часа ограничены hard stop, последний полный старт сохраняет точный московский момент',()=>{
 expect(attemptEnd('2026-11-28T09:00:00Z',2880,'2026-11-29T20:59:00Z')).toBe('2026-11-29T20:59:00.000Z');
 expect(lastFullStart(byId('math'))).toBe('2026-11-26T20:59:00.000Z');
 expect(()=>attemptEnd('bad',48,null)).toThrow();
});
it('четырёхчасовая попытка не помещается в два часа, окно старта не подменяет часы работы',()=>{
 const course=byId('cybersecurity');expect(findAttemptSlots(course,[{start:'2026-11-28T08:00:00Z',end:'2026-11-28T10:00:00Z'}],now)).toEqual([]);
 expect(findAttemptSlots(course,[{start:'2026-11-28T08:00:00Z',end:'2026-11-28T12:00:00Z'}],now)[0]).toMatchObject({start:'2026-11-28T08:00:00.000Z',end:'2026-11-28T12:00:00.000Z'});
 const product=byId('product_management');expect(findAttemptSlots(product,[{start:'2026-11-23T20:30:00Z',end:'2026-11-23T22:00:00Z'}],now)[0]?.end).toBe('2026-11-23T22:00:00.000Z');
});
it('подготовка45–60минут получает реальные приоритеты и не дублируется, полчаса не подходит',()=>{
 const tasks=createPreparation([],catalog.directions.map(d=>d.id),'basics',45);expect(tasks).toHaveLength(12);expect(tasks.filter(t=>object(t.data).priority===3)).toHaveLength(3);
 expect(createPreparation(tasks,catalog.directions.map(d=>d.id),'basics',45)).toEqual([]);expect(()=>createPreparation([],['ai'],'basics',30)).toThrow();
 const t=tasks.find(t=>object(t.data).olympiadId==='ai')!;const plan=readPlan(preparePlan([t],profile,now))!;expect(plan.result.blocks.filter(b=>b.taskId===t.id).every(b=>(Date.parse(b.end)-Date.parse(b.start))/60000>=45)).toBe(true);
});
it('неизвестный статус не означает неиспользованную попытку; короткий старт защищён от работы и сна',()=>{
 let entities=initialized();entities=entities.map(e=>e.id===attemptId('product_management')?{...e,data:{...object(e.data),participation:'unknown'}}:e);
 expect(()=>prepareAttempt(entities,profile,fresh,'product_management','2026-11-23T08:00:00Z',null,now)).toThrow();
 expect(()=>prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T08:00:00Z',null,now)).toThrow();
 const changes=prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now);
 const saved=merge(initialized(),changes),attempt=saved.find(e=>e.id===attemptId('product_management'))!;
 expect(object(attempt.data)).toMatchObject({status:'planned',participation:'not-started',plannedStart:'2026-11-23T16:00:00.000Z'});
 expect(deriveReminders(saved,profile).filter(r=>r.entityId===attempt.id).map(r=>r.offset)).toEqual([1440,60]);
 expect(deriveReminders(saved,profile).some(r=>r.entityId.startsWith('olympiad-work:')&&r.offset===10)).toBe(false);
});
it('перенос и отмена освобождают прежний будущий блок, статус начала выставляет только пользователь',()=>{
 let entities=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));
 entities=merge(entities,prepareAttempt(entities,profile,fresh,'product_management','2026-11-23T16:30:00Z',null,now));
 const blocks=readPlan(entities)!.result.blocks.filter(b=>b.taskId.startsWith('olympiad-work:'));expect(blocks).toHaveLength(1);expect(blocks[0].start).toBe('2026-11-23T16:30:00.000Z');
 entities=merge(entities,participationChanges(entities,profile,'product_management','unknown',null,'',now));expect(readPlan(entities)!.result.blocks.filter(b=>b.taskId.startsWith('olympiad-work:'))).toEqual([]);
 expect(deriveReminders(entities,profile).filter(r=>r.kind==='attempt')).toEqual([]);
});
it('многосуточная попытка планирует только оценённую активную работу после старта и до конца',()=>{
 expect(()=>prepareAttempt(initialized(),profile,fresh,'ai','2026-11-28T08:00:00Z',null,now)).toThrow();
 const saved=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'ai','2026-11-28T08:00:00Z',120,now));
 const blocks=readPlan(saved)!.result.blocks.filter(b=>b.taskId.startsWith('olympiad-work:'));
 expect(blocks.reduce((n,b)=>n+(Date.parse(b.end)-Date.parse(b.start))/60000,0)).toBe(120);expect(blocks.every(b=>b.start>='2026-11-28T08:00:00')).toBe(true);
});
it('контекст использует только разрешённые поля и не открывает чат с текстом в URL',()=>{
 const input={direction:'ИИ',category:'Специализированная',level:'С основ',topic:'Математика',goal:'Понять градиент',minutes:45,mode:'explanation' as const,sources:[{title:'Спецификация',url:byId('ai').specification.url}],previousSummary:'Повторить производные',workList:'SECRET_WORK',calendar:'SECRET_CALENDAR',otherChat:'SECRET_CHAT'};
 const text=buildStudyContext(input);expect(text).toContain('Повторить производные');expect(text).not.toContain('SECRET');
 expect(safeChatUrl('https://chatgpt.com/c/example')).toBe('https://chatgpt.com/c/example');
 for(const url of ['javascript:alert(1)','https://chatgpt.com.evil.test/x','https://u:p@chatgpt.com/','https://chatgpt.com/?q='+encodeURIComponent(text),'https://example.test/'])expect(()=>safeChatUrl(url)).toThrow();
});

it('пропущенный план нельзя молча перенести; явное «не начата» сохраняет прошлый блок',()=>{
 const later='2026-11-24T02:00:00Z',updated={...fresh,checkedAt:later};
 let entities=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));
 expect(()=>prepareAttempt(entities,profile,updated,'product_management','2026-11-26T16:00:00Z',null,later)).toThrow('missed_attempt');
 entities=merge(entities,participationChanges(entities,profile,'product_management','not-started',null,'',later));
 entities=merge(entities,prepareAttempt(entities,profile,updated,'product_management','2026-11-26T16:00:00Z',null,later));
 const blocks=readPlan(entities)!.result.blocks.filter(b=>b.taskId.startsWith('olympiad-work:'));
 expect(blocks).toHaveLength(2);expect(blocks.find(b=>b.start==='2026-11-23T16:00:00.000Z')?.state).toBe('done');expect(blocks.find(b=>b.start==='2026-11-26T16:00:00.000Z')?.state).toBe('planned');
 expect(object(entities.find(e=>e.id.startsWith('olympiad-work:'))!.data).actualMinutes).toBe(0);
});
it('повторение требует настоящую календарную дату и хранится только в выбранной теме',()=>{
 const input={summary:'Повторить метрики',errors:'Ошибка',score:'60',mastered:false,repeatOn:'2026-11-31'};
 expect(()=>saveStudyResult([],profile,'product_management','basics',input,now)).toThrow();
 const rows=saveStudyResult([],profile,'product_management','basics',{...input,repeatOn:'2026-11-24'},now);
 expect(object(rows[0].data)).toMatchObject({olympiadId:'product_management',topicId:'basics',mastered:false,score:60});expect(object(rows[1].data).notBefore).toBe('2026-11-24T02:00:00Z');
});

it('подготовка явно не помещается в полчаса; при одном окне ресурс получает приоритетная тройка',()=>{
 const rows=createPreparation([],catalog.directions.map(d=>d.id),'basics',45).map(e=>({...e,data:{...object(e.data),notBefore:'2026-11-23T03:00:00Z',deadline:'2026-11-23T03:30:00Z'}}));
 const short=readPlan(preparePlan(rows,profile,now))!.result;expect(short.blocks.filter(b=>!b.taskId.startsWith('activity:'))).toHaveLength(0);expect(short.unplaced).toHaveLength(12);expect(short.unplaced.every(t=>t.minutes===45)).toBe(true);
 const one=readPlan(preparePlan(rows.map(e=>({...e,data:{...object(e.data),deadline:'2026-11-23T03:45:00Z'}})),profile,now))!.result;
 expect(one.blocks.filter(b=>!b.taskId.startsWith('activity:'))).toHaveLength(1);expect(['ai','innovation','product_management']).toContain(object(rows.find(e=>e.id===one.blocks.find(b=>!b.taskId.startsWith('activity:'))!.taskId)!.data).olympiadId);expect(one.unplaced).toHaveLength(11);
});
it('закреплённую попытку нельзя переместить обходным календарным действием',()=>{
 const entities=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));
 const block=readPlan(entities)!.result.blocks.find(b=>b.taskId.startsWith('olympiad-work:'))!;
 expect(()=>prepareMove(entities,profile,block.id,'2026-11-24T16:00:00Z',now)).toThrow('attempt_move_only');
});
it('последний локальный итог при совпадении времени важнее старой синхронизированной записи',()=>{
 const rows:Entity[]=[{id:'s1',kind:'olympiad-session',revision:8,deleted:false,data:{olympiadId:'ai',topicId:'basics',at:now,summary:'Старый'}},{id:'s2',kind:'olympiad-session',revision:0,deleted:false,data:{olympiadId:'ai',topicId:'basics',at:now,summary:'Новый'}}];
 expect(object(studySessions(rows,'ai','basics')[0].data).summary).toBe('Новый');expect(studySessions(rows,'math','basics')).toEqual([]);
});

it('ревью1: фактический поздний старт заменяет резервирование, прошлый план остаётся в истории',()=>{
 let entities=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));
 entities=merge(entities,participationChanges(entities,profile,'product_management','started','2026-11-23T16:05:00Z','','2026-11-23T16:06:00Z'));
 const plan=readPlan(entities)!,blocks=plan.result.blocks.filter(b=>b.taskId===workId('product_management'));expect(blocks).toHaveLength(1);expect(blocks[0]).toMatchObject({start:'2026-11-23T16:05:00.000Z',end:'2026-11-23T17:35:00.000Z'});
 expect(plan.result.conflicts.some(c=>['overlap','fixed-exceeds-remaining'].includes(c.reason))).toBe(false);expect(plan.result.unplaced.filter(t=>t.taskId===workId('product_management'))).toEqual([]);
 expect(JSON.stringify(entities.filter(e=>e.kind==='plan-history'))).toContain('2026-11-23T16:00:00.000Z');
});
it('ревью2: отмена расчёта не восстанавливает резерв отменённого участия или прежнего старта',()=>{
 for(const participation of ['unknown','not-started','finished']){
  let entities=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));
  entities=merge(entities,participationChanges(entities,profile,'product_management',participation,null,'',now));entities=merge(entities,prepareUndo(entities,profile,now));
  expect(readPlan(entities)!.result.blocks.filter(b=>b.taskId===workId('product_management'))).toEqual([]);expect(deriveReminders(entities,profile).filter(r=>r.kind==='attempt')).toEqual([]);
 }
 let entities=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));entities=merge(entities,prepareAttempt(entities,profile,fresh,'product_management','2026-11-23T16:30:00Z',null,now));entities=merge(entities,prepareUndo(entities,profile,now));expect(readPlan(entities)!.result.blocks.filter(b=>b.taskId===workId('product_management')).map(b=>b.start)).toEqual(['2026-11-23T16:30:00.000Z']);
});
it('ревью3: актуальная оценка активной работы сохраняется и без предварительного плана',()=>{
 for(const planned of [false,true]){
  let entities=planned?merge(initialized(),prepareAttempt(initialized(),profile,fresh,'ai','2026-11-28T08:00:00Z',120,now)):initialized();
  entities=merge(entities,participationChanges(entities,profile,'ai','started','2026-11-28T08:05:00Z','','2026-11-28T08:06:00Z',60));
  expect(object(state(entities,'ai').data).activeWorkMinutes).toBe(60);expect(object(entities.find(e=>e.id===workId('ai'))!.data).remaining).toBe(60);expect(readPlan(entities)).not.toBeNull();
  expect(readPlan(entities)!.result.blocks.filter(b=>b.taskId===workId('ai')).every(b=>b.start>='2026-11-28T08:05:00.000Z')).toBe(true);
  entities=merge(entities,participationChanges(entities,profile,'ai','started','2026-11-28T08:05:00Z','Заметка','2026-11-28T08:07:00Z',60));expect(object(entities.find(e=>e.id===workId('ai'))!.data).remaining).toBe(60);
 }
});
function state(entities:Entity[],id:string){return entities.find(e=>e.id===attemptId(id))!;}
it('дополнение ревью: срок незавершённой подготовки следует за выбранным стартом',()=>{
 let entities=merge(initialized(),createPreparation(initialized(),['product_management'],'basics',45));
 entities=merge(entities,prepareAttempt(entities,profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));
 const preparation=()=>entities.find(e=>e.id==='olympiad-prep:2026-27:product_management:basics')!;
 expect(object(preparation().data).deadline).toBe('2026-11-23T16:00:00.000Z');
 entities=merge(entities,prepareAttempt(entities,profile,fresh,'product_management','2026-11-26T16:00:00Z',null,now));expect(object(preparation().data).deadline).toBe('2026-11-26T16:00:00.000Z');
 entities=merge(entities,participationChanges(entities,profile,'product_management','unknown',null,'',now));expect(object(preparation().data).deadline).toBe(byId('product_management').windows.at(-1)!.end);
});

it('ревью4: факт активных минут не отменяет официальное резервирование и не означает сдачу',()=>{
 let entities=merge(initialized(),prepareAttempt(initialized(),profile,fresh,'product_management','2026-11-23T16:00:00Z',null,now));
 entities=merge(entities,prepareProgress(entities,workId('product_management'),30,0,now));entities=merge(entities,preparePlan(entities,profile,now));
 expect(readPlan(entities)!.result.blocks.filter(b=>b.taskId===workId('product_management'))).toHaveLength(1);expect(deriveReminders(entities,profile).filter(r=>r.kind==='attempt')).toHaveLength(2);expect(object(state(entities,'product_management').data).participation).toBe('not-started');expect(readPlan(entities)!.result.conflicts.filter(c=>c.reason==='fixed-exceeds-remaining')).toEqual([]);
});
