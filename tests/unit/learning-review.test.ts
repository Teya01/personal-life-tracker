import {it,expect} from 'vitest';
import type {Entity} from '../../src/domain/contracts';
import {makeProfile} from '../fixtures/profile';
import {createLearningWeek,sessionRows,finishSession,moveSession,completeReview,correctSessionMinutes,reopenReview} from '../../src/features/learning/model';
import {activityResult,reopenActivity,correctActivity,moveActivity} from '../../src/features/activity/model';
import {preparePlan,readPlan,readWeekPlan,object} from '../../src/features/planner/persistence';
import {deriveReminders} from '../../worker/reminders';
import {addDays} from '../../src/features/planner/time';
const p=makeProfile(),week='2026-11-16',now='2026-11-16T02:00:00Z',merge=(a:Entity[],b:Entity[])=>[...new Map([...a,...b].map(e=>[e.id,e])).values()];
const base=()=>createLearningWeek([],p,week,now);
it('ревью1: явный перенос просроченного занятия убирает прежний незавершённый прогноз и создаёт новый блок/напоминание',()=>{
 let rows=base(),s=sessionRows(rows,week)[0];rows=merge(rows,moveSession(rows,p,s.id,'2026-11-20','2026-11-18T02:00:00Z'));const blocks=readPlan(rows)!.result.blocks.filter(b=>b.taskId===s.taskId);expect(blocks).toHaveLength(1);expect(blocks[0].start.slice(0,10)).toBe('2026-11-20');expect(deriveReminders(rows,p).some(r=>r.entityId===s.taskId&&r.due.startsWith('2026-11-20'))).toBe(true);expect(rows.some(e=>e.kind==='plan-history'&&JSON.stringify(e.data).includes('2026-11-17T'))).toBe(true);
});
it('ревью1: незавершённое просроченное повторение реально получает новую дату после исправления основного факта',()=>{
 let rows=base(),s=sessionRows(rows,week)[0];rows=merge(rows,finishSession(rows,p,s.id,'budget',[0,1,2,1,2],'Практика','','2026-11-17T03:00:00Z',25,'2026-11-17T04:00:00Z'));rows=merge(rows,moveSession(rows,p,s.id,'2026-11-19','2026-11-19T04:00:00Z'));const id='invest-review:'+s.id+':1',blocks=readPlan(rows)!.result.blocks.filter(b=>b.taskId===id);expect(blocks).toHaveLength(1);expect(blocks[0].start.slice(0,10)).toBe('2026-11-20');
});
it('ревью2: год еженедельного использования остаётся в HTTP-лимите с конвертом запроса и сохраняет факты/историю',()=>{
 let rows=base(),max=0;const s=sessionRows(rows,week)[0];rows=merge(rows,finishSession(rows,p,s.id,'budget',[0,1,2,1,2],'Практика','','2026-11-17T03:00:00Z',25,'2026-11-17T04:00:00Z'));
 for(let i=1;i<=52;i++){const date=addDays(week,i*7),changes=createLearningWeek(rows,p,date,date+'T02:00:00Z');max=Math.max(max,new TextEncoder().encode(JSON.stringify({opId:'00000000-0000-4000-8000-000000000000',baseRevision:i,changes})).length);rows=merge(rows,changes);}
 expect(max).toBeLessThan(262144);expect(rows.filter(e=>e.kind==='invest-session')).toHaveLength(106);expect(rows.filter(e=>e.kind==='invest-assessment')).toHaveLength(1);expect(readWeekPlan(rows,week)).not.toBeNull();expect(rows.filter(e=>e.kind==='progress'&&!e.deleted).reduce((n,e)=>n+Number(object(e.data).actualMinutes),0)).toBe(25);
});
it('ревью3: ошибочный пропуск отменяется, факт корректируется без удвоения минут и с историей',()=>{
 let rows=preparePlan([],p,now,week);rows=merge(rows,activityResult(rows,p,week,'skipped',0,'Ошибка',now));rows=merge(rows,reopenActivity(rows,p,week,'2026-11-16T02:05:00Z'));expect(object(rows.find(e=>e.id==='activity:'+week)!.data).state).toBe('todo');expect(deriveReminders(rows,p).filter(r=>r.entityId==='activity:'+week)).toHaveLength(1);
 rows=merge(rows,activityResult(rows,p,week,'done',30,'Хорошо','2026-11-16T05:00:00Z'));rows=merge(rows,correctActivity(rows,p,week,15,'Исправила минуты','2026-11-16T05:10:00Z'));expect(rows.filter(e=>e.kind==='progress'&&!e.deleted).reduce((n,e)=>n+Number(object(e.data).actualMinutes||0),0)).toBe(15);expect(rows.some(e=>e.kind==='workflow-correction')).toBe(true);
});
it('ревью3: исправление минут занятия и отмена повторения меняют фактический итог ровно один раз',()=>{
 let rows=base(),s=sessionRows(rows,week)[0];rows=merge(rows,finishSession(rows,p,s.id,'budget',[0,1,2,1,2],'Практика','','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z'));rows=merge(rows,correctSessionMinutes(rows,p,s.id,10,'2026-11-17T04:00:00Z'));const id='invest-review:'+s.id+':1';rows=merge(rows,completeReview(rows,p,id,'Вспомнила','2026-11-17T04:00:00Z'));rows=merge(rows,reopenReview(rows,p,id,'2026-11-17T04:05:00Z'));expect(rows.filter(e=>e.kind==='progress'&&!e.deleted).reduce((n,e)=>n+Number(object(e.data).actualMinutes||0),0)).toBe(10);expect(object(rows.find(e=>e.id===id)!.data).state).toBe('todo');expect(rows.filter(e=>e.kind==='invest-assessment')).toHaveLength(1);
});
it('ревью4: ручной выбор переносит занятие вместе с душем, защищает обязательное/работу и обновляет напоминание',()=>{
 const event:Entity={id:'mandatory',kind:'source-event',revision:0,deleted:false,data:{sourceId:'mandatory',date:week,timezone:p.timezone,starts:'11:00',ends:'12:00',subject:'Обязательный семинар',group:null,kind:'mandatory',url:'https://example.test'}};let rows=[event,...preparePlan([event],p,now,week)];expect(()=>moveActivity(rows,p,week,'13:00',now)).toThrow();rows=merge(rows,moveActivity(rows,p,week,'12:10',now));const plan=readPlan(rows)!;expect(plan.result.protected.find(r=>r.id==='activity:'+week)).toMatchObject({start:'2026-11-16T05:10:00Z',end:'2026-11-16T05:40:00.000Z'});expect(plan.result.protected.find(r=>r.id==='shower:'+week)).toMatchObject({start:'2026-11-16T05:40:00.000Z',end:'2026-11-16T06:00:00.000Z'});expect(plan.result.conflicts.filter(c=>c.date===week)).toEqual([]);expect(deriveReminders(rows,p).find(r=>r.entityId==='activity:'+week)?.due).toBe('2026-11-16T05:00:00.000Z');
});
it('ревью3: отмена ошибочного занятия отзывает его освоение, сохраняет ответы, а новая низкая проверка не использует старый балл',async()=>{
 const {reopenSession}=await import('../../src/features/learning/model');const {lessonAvailable}=await import('../../src/features/learning/progress');let rows=base(),s=sessionRows(rows,week)[0];rows=merge(rows,finishSession(rows,p,s.id,'budget',[0,1,2,1,2],'Практика','','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z'));rows=merge(rows,reopenSession(rows,p,s.id,'2026-11-16T04:10:00Z'));expect(lessonAvailable(rows,'reserve')).toBe(false);expect(rows.filter(e=>e.kind==='invest-assessment')).toHaveLength(1);rows=merge(rows,finishSession(rows,p,s.id,'budget',[0,1,2,0,0],'Новая практика','','2026-11-16T05:00:00Z',15,'2026-11-16T06:00:00Z'));expect(lessonAvailable(rows,'reserve')).toBe(false);expect(rows.filter(e=>e.kind==='progress'&&!e.deleted).reduce((n,e)=>n+Number(object(e.data).actualMinutes||0),0)).toBe(15);
});
