import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {parseStudy,parseCsvStudy} from '../../src/features/study/parse';
import {replayTask} from '../../src/features/study/replay';
import {mergeStudy,deriveStudyEntities,reconcileStudy} from '../../src/features/study/merge';
import {homeworkTasks} from '../../src/features/study/homework';
import {makeProfile} from '../fixtures/profile';
import type {Entity,SourceEvent} from '../../src/domain/contracts';
import {schedule} from '../../src/features/planner/schedule';
import {initialStudyState} from '../../worker/initial-study-state';

const html=readFileSync('tests/fixtures/study.html','utf8'),deadlines=readFileSync('tests/fixtures/deadlines.html','utf8');
const profile=makeProfile(),checkedAt='2026-11-16T13:00:00.000Z';
const options={tab:'schedule' as const,checkedAt};
const event=(overrides:Partial<SourceEvent>={}):SourceEvent=>({sourceId:'lecture',date:'2026-11-16',timezone:'Europe/Moscow',starts:'19:40',ends:'21:00',subject:'Математика для анализа данных',group:null,kind:'lecture',url:'https://example.test/live',...overrides});
it('смена группы 2→1→2 возвращает семинары, сохраняя настоящее удаление владельца',()=>{
  const parsed=parseStudy(html,options),subject='Автоматизация маркетинга';
  const initial=reconcileStudy([],parsed,profile,checkedAt),group2=initial.find(e=>e.kind==='source-event'&&(e.data as SourceEvent).group===2&&(e.data as SourceEvent).subject===subject)!;
  const group1=reconcileStudy(initial,parsed,profile,checkedAt,{[subject]:1});
  expect(group1.filter(e=>e.kind==='source-event'&&!e.deleted&&(e.data as SourceEvent).group===1)).toHaveLength(1);
  const restored=reconcileStudy(group1,parsed,profile,checkedAt,{[subject]:2});
  expect(restored.find(e=>e.id===group2.id)?.deleted).toBe(false);
  const removed=initial.map(e=>e.id===group2.id?{...e,deleted:true}:e);
  const roundtrip=reconcileStudy(reconcileStudy(removed,parsed,profile,checkedAt,{[subject]:1}),parsed,profile,checkedAt,{[subject]:2});
  expect(roundtrip.find(e=>e.id===group2.id)?.deleted).toBe(true);
});
it('подтверждённые начальные отметки относятся только к номеру 1 нужного вида задания',()=>{
  const base=parseStudy(deadlines,{tab:'deadlines',checkedAt}).homework[1];
  const items=['1','10','11','21'].map(n=>({...base,sourceId:'hw:'+n,subject:'Нейросети и no-code разработка',title:`${n} домашнее задание`}));
  const result=initialStudyState({events:[],homework:items,recognized:true,issues:[]},[]).homework;
  expect(result[0].submitted).toBe(true);expect(result.slice(1).map(h=>h.submitted)).toEqual([null,null,null]);
  expect(initialStudyState({events:[],homework:[{...items[0],kind:'laboratory'}],recognized:true,issues:[]},[]).homework[0].submitted).toBeNull();
});
it('разбирает общие занятия и группу2, не смешивая разные дисциплины в одной ячейке',()=>{
  const parsed=parseStudy(html,options);expect(parsed.recognized).toBe(true);expect(parsed.issues).toEqual([]);expect(parsed.events).toHaveLength(8);
  expect(parsed.events.filter(e=>e.group===1)).toHaveLength(1);const selected=deriveStudyEntities(parsed,profile,checkedAt);expect(selected.filter(e=>e.kind==='source-event')).toHaveLength(7);
});
it('rowspan и два интервала сохраняют даты и отдельные ссылки',()=>{
  const events=parseStudy(html,options).events;const python=events.filter(e=>e.subject.startsWith('Python'));
  expect(python.map(e=>[e.date,e.starts,e.ends,e.url])).toEqual([['2026-11-23','18:10','19:30','https://example.test/python'],['2026-11-23','19:40','21:00','https://example.test/python']]);
  expect(events.find(e=>e.date==='2026-11-17')?.provenance?.cell).toBe('B4');
});
it('сдвиг строки и времени не меняет идентичность единственной лекции',()=>{
  const old=parseStudy(html,options).events.find(e=>e.subject==='Автоматизация маркетинга'&&e.kind==='lecture')!;
  const changed=parseStudy(html.replace('18:10-19:30','18:20-19:40').replace('<th>4</th>','<th>9</th>'),options).events.find(e=>e.subject===old.subject&&e.kind==='lecture')!;
  expect(changed.sourceId).toBe(old.sourceId);expect(changed.starts).toBe('18:20');
});
it('не исполняет инструкции/скрипты и не принимает опасные ссылки',()=>{
  parseStudy(html,options);expect((globalThis as Record<string,unknown>).studyInjected).toBeUndefined();
  const parsed=parseStudy(deadlines,{tab:'deadlines',checkedAt});expect(parsed.homework[0].submissionUrl).toBeNull();
});
it('явный срок важнее положения в календаре, московский срок хранится в UTC',()=>{
  const parsed=parseStudy(deadlines,{tab:'deadlines',checkedAt});expect(parsed.homework).toHaveLength(2);
  expect(parsed.homework[0].officialDeadline).toBe('2026-11-16T20:59:00Z');expect(parsed.homework[1].officialDeadline).toBe('2026-11-18T15:00:00Z');
  expect(parsed.homework[1].provenance.sourceDate).toBe('2026-11-17');
});
it('изменение структуры не превращается в успешный пустой импорт',()=>{
  expect(parseStudy('<html>Войдите в аккаунт</html>',options).recognized).toBe(false);
  const changed=parseStudy(html.replace('Ноябрь 2026','Неизвестный месяц'),options);expect(changed.recognized).toBe(false);expect(changed.issues.length).toBeGreaterThan(0);
});
it('CSV из той же визуальной сетки служит резервом без HTML',()=>{
  const csv='Ноябрь 2026,,\nПОНЕДЕЛЬНИК,ВТОРНИК,СРЕДА\n16,17,18\n"Математика для анализа данных\nПреподаватель, лекция\n19:40-21:00",,';
  expect(parseCsvStudy(csv,options).events[0]).toMatchObject({date:'2026-11-16',starts:'19:40',ends:'21:00'});
});
it('воскресное ДЗ не теряется, если заголовок месяца объединён только на шесть столбцов',()=>{
  const value='<table><tr><td colspan="6">Ноябрь 2026</td></tr><tr>'+['ПОНЕДЕЛЬНИК','ВТОРНИК','СРЕДА','ЧЕТВЕРГ','ПЯТНИЦА','СУББОТА','Воскресенье'].map(s=>'<td>'+s+'</td>').join('')+'</tr><tr>'+[9,10,11,12,13,14,15].map(n=>'<td>'+n+'</td>').join('')+'</tr><tr>'+Array(6).fill('<td></td>').join('')+'<td>Нейросети и no-code разработка цифровых продуктов<br>1 домашнее задание<br>Дедлайн: 15 ноября, 23:59</td></tr></table>';
  expect(parseStudy(value,{tab:'deadlines',checkedAt}).homework).toHaveLength(1);
});
it.each(['18:10','19:40','21:10'])('лекция %s МСК переносится на утро17ноября, конспект учитывается один раз',starts=>{
  const task=replayTask(event({starts,ends:starts==='21:10'?'22:30':starts==='18:10'?'19:30':'21:00'}),profile)!;
  expect(task).toMatchObject({minutes:90,remaining:90,desiredWindow:{date:'2026-11-17',start:'09:00',end:'13:00'},blockedReason:'waiting-recording'});
});
it('иной старт до19:40 и семинар не превращаются в утреннюю запись',()=>{
  expect(replayTask(event({starts:'18:20',ends:'19:40'}),profile)).toBeNull();expect(replayTask(event({kind:'seminar',group:2}),profile)).toBeNull();
});
it('без ссылки на запись задача ждёт, а опубликованная запись планируется90минутами вокруг тренировки',()=>{
  const waiting=replayTask(event(),profile)!;
  const empty=schedule({profile,tasks:[waiting],locked:[],now:'2026-11-17T03:30:00Z'});expect(empty.blocks).toHaveLength(0);expect(empty.unplaced[0].reason).toBe('waiting-recording');
  const ready=replayTask(event({recordingUrl:'https://example.test/recording'}),profile)!;
  const result=schedule({profile,tasks:[ready],locked:[],now:'2026-11-17T03:30:00Z'});expect(result.blocks.reduce((n,b)=>n+(Date.parse(b.end)-Date.parse(b.start))/60000,0)).toBe(90);
});
it('поздний семинар из импорта сдвигает сон на дату окончания',()=>{
  const result=schedule({profile,tasks:[],locked:[],events:[event({kind:'seminar',group:2})],now:'2026-11-16T02:00:00Z'});
  expect(result.protected.find(p=>p.kind==='sleep'&&p.date==='2026-11-17')?.end).toBe('2026-11-17T02:30:00.000Z');
});
it('сданное ДЗ не создаёт задачи; процент без оценки не превращается в минуты',()=>{
  const h=parseStudy(deadlines,{tab:'deadlines',checkedAt}).homework[0];
  expect(homeworkTasks({...h,submitted:true,remainingMinutes:60},[],checkedAt)).toEqual([]);
  const tasks=homeworkTasks({...h,submitted:false,progressPercent:50,remainingMinutes:null},[],checkedAt);expect(tasks).toHaveLength(1);expect(tasks[0]).toMatchObject({minutes:0,blockedReason:'estimate'});
});
it('час остатка с проверкой и сдачей остаётся60минутами с зависимостями этапов',()=>{
  const h=parseStudy(deadlines,{tab:'deadlines',checkedAt}).homework[0];const tasks=homeworkTasks({...h,submitted:false,progressPercent:50,remainingMinutes:60},[],checkedAt);
  expect(tasks.reduce((n,t)=>n+t.remaining,0)).toBe(60);expect(tasks.at(-1)?.dependsOn).toEqual([tasks.at(-2)!.id]);
});
it('повторный импорт сохраняет сдачу, остаток, конспект и отмеченный факт',()=>{
  const parsed=parseStudy(html,options),imported=deriveStudyEntities(parsed,profile,checkedAt),replay=imported.find(e=>e.kind==='task')!;
  const local={...replay,data:{...(replay.data as object),remaining:20,actualMinutes:70,state:'doing',notes:'Мой конспект'}} as Entity;
  const merged=mergeStudy([local],imported);expect(merged.find(e=>e.id===local.id)?.data).toMatchObject({remaining:20,actualMinutes:70,notes:'Мой конспект'});
});
it('исчезнувшая запись сохраняется и требует проверки, не удаляется молча',()=>{
  const imported=deriveStudyEntities(parseStudy(html,options),profile,checkedAt);const merged=mergeStudy(imported,[]);
  expect(merged.find(e=>e.kind==='source-event')?.data).toMatchObject({sourceReview:true});expect(merged.every(e=>!e.deleted)).toBe(true);
});
it('полный повторный импорт не возрождает этапы сданного ДЗ',()=>{
  const parsed=parseStudy(deadlines,{tab:'deadlines',checkedAt});let previous=deriveStudyEntities(parsed,profile,checkedAt);
  previous=previous.map(e=>e.kind==='homework'?{...e,data:{...(e.data as object),submitted:true,remainingMinutes:60}}:e);
  const merged=reconcileStudy(previous,parsed,profile,checkedAt);expect(merged.filter(e=>e.kind==='task').every(e=>(e.data as Record<string,unknown>).state==='submitted')).toBe(true);
});
it('личная ссылка на запись переживает обновление и снимает ожидание',()=>{
  const parsed=parseStudy(html,options);let previous=deriveStudyEntities(parsed,profile,checkedAt);const id=previous.find(e=>e.kind==='source-event'&&(e.data as Record<string,unknown>).kind==='lecture')!.id;
  previous=previous.map(e=>e.id===id?{...e,data:{...(e.data as object),recordingUrl:'https://example.test/recording',recordingOverride:true}}:e);
  const merged=reconcileStudy(previous,parsed,profile,checkedAt),task=merged.find(e=>e.id==='replay:'+id)!;
  expect((task.data as Record<string,unknown>).blockedReason).toBeUndefined();expect((task.data as Record<string,unknown>).recordingUrl).toBe('https://example.test/recording');
});
it('изменение числа общих семинаров требует проверки, новый неоднозначный слот не блокирует время',()=>{
  const parsed=parseStudy(html,options),previous=deriveStudyEntities(parsed,profile,checkedAt);
  const expanded=parseStudy(html.replace('18:10-19:30 <a href="https://example.test/seminar-a">','16:20-17:40<br>18:10-19:30 <a href="https://example.test/seminar-a">'),options);
  const merged=reconcileStudy(previous,expanded,profile,checkedAt);expect(merged.filter(e=>e.kind==='source-event'&&(e.data as Record<string,unknown>).sourceReview).length).toBeGreaterThan(0);
  expect(merged.filter(e=>e.kind==='source-event'&&(e.data as Record<string,unknown>).inactiveSource)).toHaveLength(1);
});
it('новая длительность незатронутой записи обновляет остаток; при уже сделанной работе просит уточнить',()=>{
  const parsed=parseStudy(html,options),previous=deriveStudyEntities(parsed,profile,checkedAt),changed=parseStudy(html.replace('18:10-19:30 <a href="https://www.google.com','18:10-20:00 <a href="https://www.google.com'),options);
  const id=previous.find(e=>e.kind==='task')!.id;const fresh=reconcileStudy(previous,changed,profile,checkedAt);expect(fresh.find(e=>e.id===id)?.data).toMatchObject({minutes:120,remaining:120});
  const edited=previous.map(e=>e.id===id?{...e,data:{...(e.data as object),actualMinutes:70,remaining:20,state:'doing'}}:e);
  expect(reconcileStudy(edited,changed,profile,checkedAt).find(e=>e.id===id)?.data).toMatchObject({remaining:20,blockedReason:'source-review'});
});
it('оформление заголовка ДЗ не меняет его номер и идентичность',()=>{
  const before=parseStudy(deadlines,{tab:'deadlines',checkedAt}).homework[1];
  const after=parseStudy(deadlines.replace('1️⃣ домашнее задание','ДЗ №1 (уточнение)'),{tab:'deadlines',checkedAt}).homework[1];expect(after.sourceId).toBe(before.sourceId);
});
it('личная отметка сдачи отменяет будущую подготовку даже при прежнем закреплении',()=>{
  const h=parseStudy(deadlines,{tab:'deadlines',checkedAt}).homework[0],task=homeworkTasks({...h,submitted:false,remainingMinutes:60,progressPercent:50},[],checkedAt)[0];
  const result=schedule({profile,tasks:[{...task,state:'submitted',remaining:0}],locked:[],previous:[{id:'pinned',taskId:task.id,start:'2026-11-16T08:00:00Z',end:'2026-11-16T08:45:00Z',locked:true}],now:'2026-11-16T02:00:00Z'});expect(result.blocks).toHaveLength(0);
});
