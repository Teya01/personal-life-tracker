import {expect,it} from 'vitest';
import {makeProfile} from '../fixtures/profile';
import type {Block,Task,SourceEvent} from '../../src/domain/contracts';
import {buildDay,buildWindows} from '../../src/features/planner/windows';
import {schedule} from '../../src/features/planner/schedule';
import {recordProgress} from '../../src/features/planner/progress';
import {localToInstant} from '../../src/features/planner/time';

const profile=makeProfile();
const at=(date:string,time:string)=>new Date(`${date}T${time}:00+07:00`).toISOString();
const monday='2026-11-16';
const now=at(monday,'09:00');
const minutes=(rows:{start:string;end:string}[])=>rows.reduce((n,b)=>n+(Date.parse(b.end)-Date.parse(b.start))/60000,0);
const task=(id:string,overrides:Partial<Task>={}):Task=>({id,minutes:180,remaining:180,priority:1,deadline:null,splittable:true,minBlock:15,dependsOn:[],state:'todo',...overrides});
const block=(id:string,start:string,end:string,overrides:Partial<Block>={}):Block=>({id,taskId:id,start:at(monday,start),end:at(monday,end),locked:false,...overrides});
const seminar=(overrides:Partial<SourceEvent>={}):SourceEvent=>({sourceId:'seminar',date:monday,timezone:'Europe/Moscow',starts:'18:10',ends:'19:30',subject:'Семинар',group:2,kind:'seminar',url:'https://example.test',...overrides});

it('вычитает обед и ужин: 450 минут работы включают 60 резерва и 390 обычных',()=>{
  const windows=buildWindows(profile,monday,[]);
  expect(minutes(windows.filter(w=>w.kind==='work'||w.kind==='reserve'))).toBe(450);
  expect(minutes(windows.filter(w=>w.kind==='work'))).toBe(390);
  expect(minutes(windows.filter(w=>w.kind==='reserve'))).toBe(60);
});
it('46 обычных часов дают 1950 минут плана и 810 явного остатка',()=>{
  const result=schedule({profile,tasks:[task('load',{minutes:2760,remaining:2760})],locked:[],now});
  expect(minutes(result.blocks)).toBe(1950);expect(result.unplaced).toEqual([{taskId:'load',minutes:810,reason:'no-time'}]);
  expect(result.blocks.every(b=>new Date(b.start).getUTCDay()!==0&&new Date(b.start).getUTCDay()!==6)).toBe(true);
});
it('срочное 30 минут использует ближайшее рабочее окно, оставляя 30 минут резерва в этот день',()=>{
  const result=schedule({profile,tasks:[task('urgent',{minutes:30,remaining:30,urgent:true})],locked:[],now});
  expect(result.blocks[0]).toMatchObject({start:at(monday,'13:00'),end:at(monday,'13:30')});
  expect(minutes(result.windows.filter(w=>w.kind==='reserve'&&w.start.startsWith('2026-11-16')))).toBe(30);
});
it('90 минут срочного вытесняют 30 минут обычной работы, без двойного резервирования',()=>{
  const deadline=at(monday,'22:00');const result=schedule({profile,tasks:[task('ordinary',{minutes:390,remaining:390,deadline}),task('urgent',{minutes:90,remaining:90,urgent:true,deadline})],locked:[],now});
  expect(minutes(result.blocks.filter(b=>b.taskId==='urgent'))).toBe(90);
  expect(minutes(result.blocks.filter(b=>b.taskId==='ordinary'))).toBe(360);
  expect(result.unplaced).toEqual([{taskId:'ordinary',minutes:30,reason:'deadline'}]);
  expect(minutes(result.windows.filter(w=>w.kind==='reserve'&&w.start.startsWith('2026-11-16')))).toBe(0);
});
it('неделимые три часа помещаются после обеда непрерывно',()=>{
  const result=schedule({profile,tasks:[task('whole',{splittable:false})],locked:[],now});
  expect(result.blocks).toHaveLength(1);expect(result.blocks[0]).toMatchObject({start:at(monday,'15:00'),end:at(monday,'18:00')});
});
it('делимые три часа используют час до обеда и два после',()=>{
  const result=schedule({profile,tasks:[task('split')],locked:[],now});
  expect(result.blocks.map(b=>[b.start,b.end])).toEqual([[at(monday,'13:00'),at(monday,'14:00')],[at(monday,'15:00'),at(monday,'17:00')]]);
});
it('не оставляет хвост короче minBlock и не сокращает трудоёмкость',()=>{
  const result=schedule({profile,tasks:[task('min',{minutes:70,remaining:70,minBlock:40})],locked:[],now});
  expect(result.blocks.map(b=>[b.start,b.end])).toEqual([[at(monday,'15:00'),at(monday,'16:10')]]);
});
it('зависимость размещается раньше важной зависимой задачи, завершённая не повторяется',()=>{
  const result=schedule({profile,tasks:[task('homework',{minutes:30,remaining:30,priority:10,dependsOn:['lecture','done']}),task('lecture',{minutes:30,remaining:30}),task('done',{state:'done',remaining:0})],locked:[],now});
  expect(result.blocks.map(b=>b.taskId)).toEqual(['lecture','homework']);expect(result.blocks[1].start).toBe(result.blocks[0].end);
});
it('неизвестная и циклическая зависимости остаются объяснёнными',()=>{
  const result=schedule({profile,tasks:[task('missing',{dependsOn:['absent']}),task('a',{dependsOn:['b']}),task('b',{dependsOn:['a']})],locked:[],now});
  expect(result.blocks).toHaveLength(0);expect(result.unplaced).toHaveLength(3);expect(result.unplaced.every(u=>u.reason==='dependency')).toBe(true);
});
it('дедлайн обрезает доступность и не передвигается вслед за задачей',()=>{
  const result=schedule({profile,tasks:[task('due',{minutes:240,remaining:240,deadline:at(monday,'16:00')})],locked:[],now});
  expect(minutes(result.blocks)).toBe(120);expect(result.unplaced).toEqual([{taskId:'due',minutes:120,reason:'deadline'}]);
});
it('сохраняет закреплённые, завершённые и начатые блоки без изменения их времени',()=>{
  const previous=[block('past','10:00','10:30',{state:'done'}),block('active','13:00','14:00'),block('pinned','18:00','19:00',{locked:true}),block('rebuild','19:00','20:00')];
  const result=schedule({profile,tasks:[],locked:[],previous,now:at(monday,'13:30')});
  expect(result.blocks).toEqual(previous.slice(0,3));expect(previous[3].start).toBe(at(monday,'19:00'));
});
it('прошедший блок без отметки требует уточнения и не создаёт повтор полного остатка',()=>{
  const t=task('past',{minutes:60,remaining:60});const result=schedule({profile,tasks:[t],locked:[],previous:[block('past','13:00','14:00')],now:at(monday,'15:00')});
  expect(result.blocks).toHaveLength(1);expect(result.blocks[0].state).toBe('needs-review');expect(result.unplaced).toEqual([{taskId:'past',minutes:60,reason:'needs-review'}]);expect(t.remaining).toBe(60);
});
it('для начатого блока учитывает только его будущую часть и известный остаток',()=>{
  const result=schedule({profile,tasks:[task('active',{remaining:120})],locked:[],previous:[block('active','13:00','14:00',{state:'doing'})],now:at(monday,'13:30')});
  expect(result.blocks[0].start).toBe(at(monday,'13:00'));expect(minutes(result.blocks.slice(1))).toBe(90);
});
it('факт и остаток вводятся отдельно, а исходная оценка не перезаписывается',()=>{
  const t=task('progress');const next=recordProgress(t,60,120);expect(next).toMatchObject({minutes:180,actualMinutes:60,remaining:120,state:'doing'});expect(t.remaining).toBe(180);
  expect(recordProgress(next,0,0).state).toBe('done');expect(()=>recordProgress(t,-1,0)).toThrow();
});
it('одинаковые входные данные и иной порядок списка дают тот же план',()=>{
  const tasks=[task('z',{minutes:30,remaining:30}),task('a',{minutes:30,remaining:30})];
  expect(schedule({profile,tasks,locked:[],now})).toEqual(schedule({profile,tasks:[...tasks].reverse(),locked:[],now}));
});
it('касающиеся границы не конфликтуют, пересекающиеся жёсткие блоки видны',()=>{
  const a=block('one','15:00','16:00',{locked:true}),b=block('two','16:00','17:00',{locked:true});
  expect(schedule({profile,tasks:[],locked:[a,b],now}).conflicts).toHaveLength(0);
  expect(schedule({profile,tasks:[],locked:[a,{...b,start:at(monday,'15:59')}],now}).conflicts.some(c=>c.reason==='overlap')).toBe(true);
});
it('защищает 180 непрерывных минут субботы от личных задач',()=>{
  const result=schedule({profile,tasks:[task('personal',{category:'personal',minutes:3000,remaining:3000})],locked:[],now});
  const rest=result.protected.find(p=>p.kind==='rest'&&p.date==='2026-11-21')!;expect(minutes([rest])).toBe(180);
  expect(result.blocks.every(b=>Date.parse(b.end)<=Date.parse(rest.start)||Date.parse(b.start)>=Date.parse(rest.end))).toBe(true);
});
it('три свободных часа по отдельности не заменяют защищённое окно субботы',()=>{
  const date='2026-11-21';const locked=[['00:00','14:00'],['15:00','16:00'],['17:00','18:00'],['19:00','23:59']].map(([start,end],i)=>({id:'busy'+i,taskId:'busy'+i,start:at(date,start),end:at(date,end),locked:true}));
  expect(schedule({profile,tasks:[],locked,now}).conflicts.some(c=>c.reason==='rest-unavailable'&&c.date===date)).toBe(true);
});
it('семинар до 01:00 сдвигает сон и завтрак на дату окончания в Новосибирске',()=>{
  const day=buildDay(profile,'2026-11-17',[seminar({starts:'19:40',ends:'21:00'})]);
  expect(day.protected.find(p=>p.kind==='sleep')).toMatchObject({start:at('2026-11-17','01:30'),end:at('2026-11-17','09:30')});
  expect(day.protected.find(p=>p.kind==='breakfast')).toMatchObject({start:at('2026-11-17','10:00'),end:at('2026-11-17','10:30')});
});
it('онлайн-семинар переносит весь семейный час, лекция 18:10 сохраняет его',()=>{
  const day=buildDay(profile,monday,[seminar()]);expect(day.protected.find(p=>p.kind==='family')).toMatchObject({start:at(monday,'10:00'),end:at(monday,'11:00')});
  const lecture=buildDay(profile,monday,[seminar({kind:'lecture'})]);expect(lecture.protected.find(p=>p.kind==='family')).toMatchObject({start:at(monday,'22:00'),end:at(monday,'23:00')});
});
it('обязательное занятие в 11:00 не удаляет тренировку, а показывает конфликт',()=>{
  const day=buildDay(profile,monday,[seminar({starts:'07:00',ends:'07:30'})]);expect(day.conflicts.some(c=>c.reason==='overlap')).toBe(true);expect(day.protected.some(p=>p.kind==='activity')).toBe(true);
});
it('переводит местную дату через UTC-полночь без добавления лишнего дня',()=>{
  expect(localToInstant('2026-11-17','01:00','Asia/Novosibirsk')).toBe('2026-11-16T18:00:00Z');
});
it('нулевая оценка остаётся входящей, а не нулевым блоком',()=>{
  const result=schedule({profile,tasks:[task('unknown',{minutes:0,remaining:0})],locked:[],now});expect(result.blocks).toHaveLength(0);expect(result.unplaced).toEqual([{taskId:'unknown',minutes:0,reason:'estimate'}]);
});
it('желаемое утро ограничивает личную задачу и не переносит остаток скрыто на другой день',()=>{
  const result=schedule({profile,tasks:[task('replay',{category:'study',minutes:180,remaining:180,desiredWindow:{date:'2026-11-17',start:'09:00',end:'13:00'}})],locked:[],now});
  expect(minutes(result.blocks)).toBe(160);expect(result.unplaced).toEqual([{taskId:'replay',minutes:20,reason:'desired-window'}]);
});
it('личное срочное событие не расходует рабочий резерв',()=>{
  const result=schedule({profile,tasks:[task('personal',{category:'personal',urgent:true,minutes:60,remaining:60})],locked:[block('personal','10:00','11:00',{locked:true})],now});
  expect(minutes(result.windows.filter(w=>w.kind==='reserve'&&w.start.startsWith('2026-11-16')))).toBe(60);
});
it('закрепление рабочей задачи вне рабочего окна показывает нарушение, сохраняя исходный блок',()=>{
  const fixed=block('work','10:00','11:00',{locked:true});const result=schedule({profile,tasks:[task('work',{minutes:60,remaining:60})],locked:[fixed],now});
  expect(result.blocks).toContainEqual(fixed);expect(result.conflicts.some(c=>c.reason==='outside-work')).toBe(true);
});
it('сохраняет закреплённое время, но показывает нарушенный дедлайн',()=>{
  const result=schedule({profile,tasks:[task('work',{minutes:60,remaining:60,deadline:at(monday,'16:00')})],locked:[block('work','17:00','18:00',{locked:true})],now});
  expect(result.conflicts.some(c=>c.reason==='deadline')).toBe(true);
});
it('закреплённая зависимая задача не скрывает нарушение порядка предпосылки',()=>{
  const result=schedule({profile,tasks:[task('parent'),task('child',{minutes:60,remaining:60,dependsOn:['parent']})],locked:[block('child','15:00','16:00',{locked:true})],now});
  expect(result.conflicts.some(c=>c.reason==='dependency')).toBe(true);
});
it('закреплённый объём больше известного остатка показывается как конфликт',()=>{
  const result=schedule({profile,tasks:[task('work',{minutes:30,remaining:30})],locked:[block('work','15:00','16:00',{locked:true})],now});
  expect(result.conflicts.some(c=>c.reason==='fixed-exceeds-remaining')).toBe(true);
});
it('срочная цепочка получает очередь раньше обычной работы, но предпосылка не расходует резерв',()=>{
  const deadline=at(monday,'22:00');const result=schedule({profile,tasks:[task('ordinary',{minutes:390,remaining:390,priority:3,deadline}),task('parent',{minutes:30,remaining:30,deadline}),task('urgent',{minutes:30,remaining:30,urgent:true,deadline,dependsOn:['parent']})],locked:[],now});
  expect(minutes(result.blocks.filter(b=>b.taskId==='urgent'))).toBe(30);expect(minutes(result.blocks.filter(b=>b.taskId==='ordinary'))).toBe(360);
  expect(minutes(result.windows.filter(w=>w.kind==='reserve'&&w.start.startsWith('2026-11-16')))).toBe(30);
});
it('неделимые срочные 90 минут могут пересечь условную границу резерва',()=>{
  const result=schedule({profile,tasks:[task('urgent',{minutes:90,remaining:90,splittable:false,urgent:true,deadline:at(monday,'22:00')})],locked:[],now:at(monday,'20:30')});
  expect(result.blocks).toHaveLength(1);expect(result.blocks[0]).toMatchObject({start:at(monday,'20:30'),end:at(monday,'22:00')});
});
it('первый вечерний расчёт не переносит семью в прошлое',()=>{
  const result=schedule({profile,tasks:[],locked:[],events:[seminar()],now:at(monday,'16:00')});
  expect(result.protected.some(p=>p.kind==='family'&&p.date===monday)).toBe(false);expect(result.conflicts.some(c=>c.reason==='family-unavailable')).toBe(true);
});
it('уже выбранный и начатый семейный час сохраняется при вечернем пересчёте',()=>{
  const early=schedule({profile,tasks:[],locked:[],events:[seminar()],now});
  const later=schedule({profile,tasks:[],locked:[],events:[seminar()],now:at(monday,'16:00'),previousProtection:early.protected});
  expect(later.protected.find(p=>p.kind==='family'&&p.date===monday)).toEqual(early.protected.find(p=>p.kind==='family'&&p.date===monday));
});
it('первый расчёт субботы защищает три будущих часа, не предполагая уже состоявшийся отдых',()=>{
  const instant=at('2026-11-21','16:00'),result=schedule({profile,tasks:[],locked:[],now:instant});
  expect(result.protected.find(p=>p.kind==='rest')).toMatchObject({start:instant,end:at('2026-11-21','19:00')});
});
