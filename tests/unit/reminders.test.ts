import {it,expect} from 'vitest';
import {deriveReminders,isQuiet,deliveryWindow} from '../../worker/reminders';
import {makeProfile} from '../fixtures/profile';
import type {Entity,SourceEvent} from '../../src/domain/contracts';
const profile=makeProfile();
const entity=(id:string,kind:string,data:unknown,revision=1):Entity=>({id,kind,data:JSON.parse(JSON.stringify(data)),revision,deleted:false});
const task=entity('t','task',{title:'Подготовка',state:'todo',remaining:30,category:'personal'});
const plan=entity('active-plan','plan',{version:1,result:{blocks:[{id:'b',taskId:'t',start:'2026-11-18T04:00:00Z',end:'2026-11-18T04:30:00Z',locked:false}],protected:[{id:'activity:2026-11-18',date:'2026-11-18',kind:'activity',label:'Движение',start:'2026-11-18T04:00:00Z',end:'2026-11-18T04:30:00Z'}]}});
it('обычная задача и тренировка11:00 получают10:50 без дополнительной занятости',()=>{
 const reminders=deriveReminders([task,plan],profile);expect(reminders).toHaveLength(2);expect(reminders.every(r=>r.due==='2026-11-18T03:50:00.000Z')).toBe(true);
 expect(JSON.stringify(plan)).not.toContain('03:50');
});
it('несданное ДЗ72/24/3часа; сдача и повтор источника не возрождают очередь',()=>{
 const h=entity('hw','homework',{submitted:false,officialDeadline:'2026-11-20T15:00:00Z',title:'ДЗ'});
 expect(deriveReminders([h],profile).map(r=>r.offset)).toEqual([4320,1440,180]);
 expect(deriveReminders([{...h,data:{...h.data as object,submitted:true}}],profile)).toEqual([]);
 expect(deriveReminders([h],profile)).toEqual(deriveReminders([h],profile));
});
it('реальная попытка имеет24часа/60минут, без обычных10минут',()=>{
 const attempt=entity('a','olympiad-attempt',{plannedStart:'2026-11-20T15:00:00Z',status:'planned',title:'Отбор'});
 const linked={...task,data:{...task.data as object,category:'attempt'}};
 const reminders=deriveReminders([attempt,linked,{...plan,data:{version:1,result:{blocks:[{id:'b',taskId:'t',start:'2026-11-20T15:00:00Z'}],protected:[]}}}],profile);
 expect(reminders.map(r=>r.offset)).toEqual([1440,60]);
});
it('перенос и завершение задачи отменяют старое событие, ревизия входит в идентичность',()=>{
 const before=deriveReminders([task,plan],profile)[0];
 const moved=entity('active-plan','plan',{version:1,result:{blocks:[{id:'b',taskId:'t',start:'2026-11-18T05:00:00Z'}],protected:[]}},2);
 expect(deriveReminders([task,moved],profile)[0].id).not.toBe(before.id);
 expect(deriveReminders([{...task,data:{...task.data as object,state:'done'}},moved],profile)).toEqual([]);
});
it('тихие часы включают начало и исключают конец; после позднего семинара09:15ещё тихо',()=>{
 const late:SourceEvent={sourceId:'s',subject:'Математика',date:'2026-11-17',starts:'19:40',ends:'21:00',timezone:'Europe/Moscow',kind:'seminar',group:2,url:'https://example.test/seminar'};
 expect(isQuiet('2026-11-17T18:00:00Z',profile,[])).toBe(true);
 expect(isQuiet('2026-11-18T02:00:00Z',profile,[])).toBe(false);
 expect(isQuiet('2026-11-18T02:15:00Z',profile,[late])).toBe(true);
 expect(isQuiet('2026-11-18T02:30:00Z',profile,[late])).toBe(false);
});
it('отложенное предупреждение ждёт пробуждения только пока актуально, TTLне пересекает сон',()=>{
 expect(deliveryWindow('2026-11-18T20:00:00Z','2026-11-19T01:00:00Z',profile,[])).toMatchObject({action:'skip'});
 expect(deliveryWindow('2026-11-18T20:00:00Z','2026-11-19T05:00:00Z',profile,[])).toMatchObject({action:'defer',next:'2026-11-19T02:00:00.000Z'});
 const result=deliveryWindow('2026-11-18T17:59:30Z','2026-11-19T05:00:00Z',profile,[]);expect(result).toMatchObject({action:'send',ttl:30});
});
it('единый обзор недели получает одно предупреждение за10минут',()=>{
 const review=entity('active-plan','plan',{version:1,result:{blocks:[],protected:[{id:'weekly-review:2026-11-29',date:'2026-11-29',kind:'weekly-review',label:'Обзор недели',start:'2026-11-29T02:00:00Z',end:'2026-11-29T02:30:00Z'}]}});
 expect(deriveReminders([review],profile)).toMatchObject([{kind:'task',title:'Обзор недели',due:'2026-11-29T01:50:00.000Z'}]);
});
