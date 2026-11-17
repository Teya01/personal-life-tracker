import {it,expect,vi} from 'vitest';
import type {Entity} from '../../src/domain/contracts';
import {makeProfile} from '../fixtures/profile';
import {readAreas,updateBalance,balanceReport,calendarEntries,occupiedMinutes} from '../../src/features/balance/model';
import {prepareMove,preparePlan,readPlan} from '../../src/features/planner/persistence';
const profile=makeProfile(),now='2026-11-23T02:00:00Z',week='2026-11-23';
const row=(id:string,kind:string,data:Entity['data']):Entity=>({id,kind,data,revision:0,deleted:false});
const task=row('t','task',{title:'Работа',minutes:60,remaining:60,priority:1,deadline:null,splittable:false,minBlock:15,dependsOn:[],state:'todo',category:'work',balanceAreaId:'career'});
it('оценка вводится явно, хранит дату и историю; задачи не меняют удовлетворённость',()=>{
 const initial=readAreas([],profile);expect(initial).toHaveLength(8);
 const rating=updateBalance('career',4,'2026-11-23');expect(rating.changes[0].kind).toBe('balance-rating');
 const entities=[...rating.changes,task];expect(balanceReport(entities,profile,null,week).areas[0].score).toBe(4);
 expect(balanceReport([],profile,null,week).areas[0].score).toBeNull();
 expect(()=>updateBalance('career',0,'2026-11-23')).toThrow();expect(()=>updateBalance('career',11,'2026-11-23')).toThrow();expect(()=>updateBalance('career',5,'2026-02-30')).toThrow();
 expect(updateBalance('career',5,'2026-11-24').changes[0].id).not.toBe(rating.changes[0].id);
});
it('семейный завтрак связан с двумя сферами, занимает только 30 минут',()=>{
 const plan={version:1 as const,weekStart:week,createdAt:now,historyId:'h',result:{blocks:[],windows:[],unplaced:[],conflicts:[],protected:[{id:'breakfast:'+week,date:week,kind:'breakfast',label:'Завтрак',start:'2026-11-23T02:30:00Z',end:'2026-11-23T03:00:00Z'}]}};
 const labels=row('labels','time-labels',{targetId:'breakfast:'+week,labels:['family']});
 const entries=calendarEntries([labels],plan);expect(entries[0].areaIds).toContain('family');expect(entries[0].areaIds).toContain('health');expect(occupiedMinutes(entries)).toBe(30);
 expect(balanceReport([labels],profile,plan,week).occupied).toBe(30);
});
it('факт берётся из журнала текущей недели отдельно от плана и целей',()=>{
 const entities=[task,row('p','progress',{taskId:'t',actualMinutes:10,at:now}),row('old','progress',{taskId:'t',actualMinutes:90,at:'2026-11-16T02:00:00Z'}),row('g','goal',{title:'Проект',areaId:'career',state:'done'})];
 const changes=preparePlan(entities,profile,now,week),plan=readPlan(changes)!;const report=balanceReport([...entities,...changes],profile,plan,week);
 expect(report.areas[0]).toMatchObject({score:null,planned:60,actual:10,goals:1,completedGoals:1});
});
it('воскресный обзор выделяет один целый блок 30 минут и объясняет отсутствие места',()=>{
 const plan=readPlan(preparePlan([],profile,now,week))!;const review=plan.result.protected.filter(p=>p.kind==='weekly-review');expect(review).toHaveLength(1);expect(occupiedMinutes(review)).toBe(30);
 const blocked=row('event','source-event',{sourceId:'all-sunday',date:'2026-11-29',timezone:profile.timezone,starts:'09:00',ends:'00:00',kind:'mandatory',subject:'Занято',group:null,url:''});
 expect(readPlan(preparePlan([blocked],profile,now,week))!.result.conflicts.some(c=>c.reason==='review-unavailable')).toBe(true);
});
it('кнопочный перенос закрепляет будущее время, не пересекает обед и не меняет прошлое',()=>{
 const entities=[task,...preparePlan([task],profile,now,week)],block=readPlan(entities)!.result.blocks.find(b=>b.taskId==='t')!;
 const moved=readPlan(prepareMove(entities,profile,block.id,'2026-11-23T08:00:00Z',now))!;
 expect(moved.result.blocks.find(b=>b.id===block.id)).toMatchObject({start:'2026-11-23T08:00:00Z',locked:true});
 expect(()=>prepareMove(entities,profile,block.id,'2026-11-23T07:00:00Z',now)).toThrow();
 expect(()=>prepareMove(entities,profile,block.id,'2026-11-23T08:00:00Z','2026-11-23T09:00:00Z')).toThrow();
});
it('удаление задачи не стирает ранее введённый факт из отчёта сферы',()=>{
 const report=balanceReport([{...task,deleted:true},row('p','progress',{taskId:'t',actualMinutes:10,at:now})],profile,null,week);
 expect(report.areas[0].actual).toBe(10);
});
it('учебная задача прежнего импорта без поля сферы учитывается в обучении',()=>{
 const study=row('study','task',{title:'Лекция',minutes:40,remaining:40,priority:1,deadline:null,splittable:false,minBlock:15,dependsOn:[],state:'todo',category:'study'});
 const plan=readPlan(preparePlan([study],profile,now,week));expect(balanceReport([study],profile,plan,week).areas.find(a=>a.id==='growth')?.planned).toBe(40);
});
it('отмена ручного переноса возвращает прежнее время и прежнее закрепление',async()=>{
 const {prepareUndo}=await import('../../src/features/planner/persistence');
 let entities=[task,...preparePlan([task],profile,now,week)];const before=readPlan(entities)!.result.blocks.find(b=>b.taskId==='t')!;
 const moved=prepareMove(entities,profile,before.id,'2026-11-23T08:00:00Z',now);entities=[...new Map([...entities,...moved].map(e=>[e.id,e])).values()];
 const restored=readPlan(prepareUndo(entities,profile,now))!;expect(restored.result.blocks.find(b=>b.taskId==='t')).toMatchObject({start:before.start,end:before.end,locked:before.locked});
});
it('отчёт выбранной недели читает сохранённую историю после переключения активной недели',()=>{
 let entities=[task,...preparePlan([task],profile,now,week)];const first=balanceReport(entities,profile,readPlan(entities),week);
 entities=[...new Map([...entities,...preparePlan(entities,profile,now,'2026-11-30')].map(e=>[e.id,e])).values()];
 const previous=balanceReport(entities,profile,readPlan(entities),week);expect(previous.planned).toBe(first.planned);expect(previous.occupied).toBe(first.occupied);
});
it('перенос не вычитает резерв повторно после уже запланированного срочного часа',()=>{
 const ordinary=row('ordinary','task',{...(task.data as object),title:'Обычная',minutes:360,remaining:360,splittable:true});
 const urgent=row('urgent','task',{...(task.data as object),urgent:true});
 const entities=[ordinary,urgent,...preparePlan([ordinary,urgent],profile,now,week)];const block=readPlan(entities)!.result.blocks.find(b=>b.taskId==='ordinary'&&b.start==='2026-11-23T13:30:00.000Z')!;
 expect(block).toBeDefined();expect(()=>prepareMove(entities,profile,block.id,'2026-11-23T14:00:00Z',now)).not.toThrow();
});
it('следующая локальная оценка того же дня видна даже при неизменившихся часах',()=>{
 vi.useFakeTimers({now:new Date('2026-11-23T02:00:00Z')});try{
 const first=updateBalance('career',4,'2026-11-23').changes[0],confirmed={...first,revision:10};
 const pending=updateBalance('career',7,'2026-11-23',[confirmed]).changes[0];
 expect(ratingHistoryForTest([confirmed,pending])).toBe(7);
 }finally{vi.useRealTimers();}
});
function ratingHistoryForTest(entities:Entity[]){return balanceReport(entities,profile,null,week).areas[0].score;}
