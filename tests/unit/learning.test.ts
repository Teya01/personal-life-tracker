import {it,expect} from 'vitest';
import type {Entity,Profile} from '../../src/domain/contracts';
import {makeProfile} from '../fixtures/profile';
import {canAdvance,grade,lessonAvailable,lessons} from '../../src/features/learning/progress';
import {reviewDates} from '../../src/features/learning/reviews';
import {createLearningWeek,finishSession,moveSession,completeReview,merge,sessionRows} from '../../src/features/learning/model';
import {activityTasks,activityResult,changeActivity,workouts} from '../../src/features/activity/model';
import {preparePlan,readPlan,object,prepareProgress,prepareUndo} from '../../src/features/planner/persistence';
import {buildStudyContext} from '../../src/features/olympiads/context';
import {deriveReminders} from '../../worker/reminders';
const p=makeProfile(),week='2026-11-16',now='2026-11-16T02:00:00Z';
const base=()=>createLearningWeek([],p,week,now);
const first=(rows:Entity[])=>sessionRows(rows,week)[0];
it('ровно80% открывает следующий урок, отсутствие/неполный/некорректный результат — нет',()=>{
 expect(canAdvance(4,5)).toBe(true);for(const [n,d] of [[3,5],[0,0],[NaN,5],[6,5],[4.5,5]])expect(canAdvance(n,d)).toBe(false);
 expect(lessonAvailable([],lessons[0].id)).toBe(true);expect(lessonAvailable([],lessons[1].id)).toBe(false);expect(()=>grade(lessons[0].id,[0])).toThrow();
});
it('1/3/7 — местные даты, в том числе следующая неделя, месяц и год',()=>{
 expect(reviewDates('2026-11-16')).toEqual(['2026-11-17','2026-11-19','2026-11-23']);expect(reviewDates('2026-12-30')).toEqual(['2026-12-31','2027-01-02','2027-01-06']);expect(()=>reviewDates('2026-02-30')).toThrow();
});
it('два занятия25 и шесть повторений5; повтор создания не дублирует задачи или отменённые записи',()=>{
 let rows=base(),tasks=rows.filter(e=>e.kind==='task'&&object(e.data).workflow==='learning');expect(tasks.filter(e=>object(e.data).tag==='invest-session').map(e=>object(e.data).minutes)).toEqual([25,25]);expect(tasks.filter(e=>object(e.data).tag==='invest-review').map(e=>object(e.data).minutes)).toEqual([5,5,5,5,5,5]);
 const count=tasks.length;const t=tasks[0];rows=merge(rows,[{...t,deleted:true}]);rows=merge(rows,createLearningWeek(rows,p,week,now));expect(rows.filter(e=>e.kind==='task'&&object(e.data).workflow==='learning')).toHaveLength(count);expect(rows.find(e=>e.id===t.id)!.deleted).toBe(true);
});
it('низкий балл сохраняет ответы, ошибки и практику; переоткрытие материала не открывает следующий урок',()=>{
 let rows=base(),s=first(rows),answers=lessons[0].questions.map(q=>q.correct);answers[3]=(answers[3]+1)%3;answers[4]=(answers[4]+1)%3;
 rows=merge(rows,finishSession(rows,p,s.id,lessons[0].id,answers,'Учебный расчёт: 60000−45000=15000','Повторить расходы','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z'));
 const a=object(rows.find(e=>e.kind==='invest-assessment')!.data);expect(a.correct).toBe(3);expect(a.errors).toHaveLength(2);expect(a.practice).toContain('15000');expect(lessonAvailable(rows,lessons[1].id)).toBe(false);
});
it('пересдача4/5 открывает следующий урок, история60% остаётся, минуты и повторения не удваиваются',()=>{
 let rows=base(),s=first(rows),good=lessons[0].questions.map(q=>q.correct),bad=[...good];bad[0]=(bad[0]+1)%3;bad[1]=(bad[1]+1)%3;
 const done=(a:number[])=>finishSession(rows,p,s.id,lessons[0].id,a,'Пример расчёта','Итог','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z');rows=merge(rows,done(bad));good[0]=(good[0]+1)%3;rows=merge(rows,done(good));expect(lessonAvailable(rows,lessons[1].id)).toBe(true);expect(rows.filter(e=>e.kind==='invest-assessment')).toHaveLength(2);expect(rows.filter(e=>e.kind==='task'&&object(e.data).tag==='invest-review')).toHaveLength(6);expect(rows.filter(e=>e.kind==='progress').reduce((n,e)=>n+Number(object(e.data).actualMinutes||0),0)).toBe(25);
});
it('будущее занятие, закрытая тема и смена темы завершённого занятия не подделывают освоение',()=>{
 const rows=base(),s=first(rows),answers=lessons[0].questions.map(q=>q.correct);
 expect(()=>finishSession(rows,p,s.id,lessons[1].id,answers,'Практика','','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z')).toThrow();expect(()=>finishSession(rows,p,s.id,lessons[0].id,answers,'Практика','','2026-11-17T03:00:00Z',25,now)).toThrow();
});
it('перенос пересчитывает незавершённые повторения, сохраняет выполненное и снимает старые блоки/уведомления',()=>{
 let rows=base(),s=first(rows);rows=merge(rows,finishSession(rows,p,s.id,lessons[0].id,lessons[0].questions.map(q=>q.correct),'Практика','','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z'));
 const review=rows.find(e=>e.kind==='task'&&object(e.data).sessionId===s.id&&object(e.data).offset===1)!;rows=merge(rows,completeReview(rows,p,review.id,'Вспомнила формулу','2026-11-17T03:00:00Z'));
 rows=merge(rows,moveSession(rows,p,s.id,'2026-11-18','2026-11-19T04:00:00Z'));
 expect(object(rows.find(e=>e.id===review.id)!.data).reviewDate).toBe('2026-11-17');expect(rows.filter(e=>e.kind==='task'&&object(e.data).sessionId===s.id&&object(e.data).offset===7).map(e=>object(e.data).reviewDate)).toEqual(['2026-11-25']);
 expect(readPlan(rows)!.result.blocks.filter(b=>b.taskId.includes(s.id)&&b.taskId!==review.id&&b.start.startsWith('2026-11-23'))).toEqual([]);
});
it('повторение нельзя завершить до основного занятия; общая форма факта не обходит учебный процесс',()=>{
 const rows=base(),review=rows.find(e=>e.kind==='task'&&object(e.data).tag==='invest-review')!,s=first(rows);expect(()=>completeReview(rows,p,review.id,'','2026-11-17T03:00:00Z')).toThrow();expect(()=>prepareProgress(rows,s.taskId,25,0,now)).toThrow('workflow_only');
});
it('при перегрузке занятия остаются неразмещёнными, не занимая сон или семью',()=>{
 const q=structuredClone(p);q.work.days=[1,2,3,4,5,6,7];q.work.window={start:'09:00',end:'23:59'};const rows=createLearningWeek([],q,week,now);const plan=readPlan(rows)!;expect(plan.result.unplaced.filter(u=>u.taskId.startsWith('invest-task:'))).toHaveLength(2);expect(plan.result.blocks.filter(b=>b.taskId.startsWith('invest-task:'))).toEqual([]);
});
it('семь задач активности связаны с одним защищённым окном и душем; пересчёт не дублирует',()=>{
 let rows=preparePlan([],p,now,week);rows=merge(rows,preparePlan(rows,p,now,week));const tasks=rows.filter(e=>e.kind==='task'&&object(e.data).workflow==='activity'),plan=readPlan(rows)!;expect(tasks).toHaveLength(7);expect(plan.result.protected.filter(r=>r.kind==='shower')).toHaveLength(7);expect(plan.result.blocks.filter(b=>b.taskId.startsWith('activity:'))).toHaveLength(7);
 for(const b of plan.result.blocks.filter(b=>b.taskId.startsWith('activity:'))){expect(b.start.slice(11,16)).toBe('04:00');expect(b.end.slice(11,16)).toBe('04:30');}
 expect(plan.result.conflicts.filter(c=>c.reason==='overlap')).toEqual([]);expect(deriveReminders(rows,p).filter(r=>r.entityId.startsWith('activity:'))).toHaveLength(7);
});
it('пропуск не удваивает нагрузку и отменяет единственное напоминание; самочувствие хранится явно',()=>{
 let rows=preparePlan([],p,now,week);rows=merge(rows,activityResult(rows,p,'2026-11-16','skipped',0,'Устала','2026-11-16T04:40:00Z'));rows=merge(rows,preparePlan(rows,p,'2026-11-16T04:40:00Z',week));expect(deriveReminders(rows,p).filter(r=>r.entityId==='activity:2026-11-16')).toEqual([]);expect(object(rows.find(e=>e.id==='activity:2026-11-17')!.data).minutes).toBe(30);expect(object(rows.find(e=>e.id==='activity-log:2026-11-16')!.data).wellbeing).toBe('Устала');
});
it('недоступное видео отмечается и заменяется явно, интенсивность не растёт после выполнения',()=>{
 let rows=activityTasks([],p,week),id='activity:2026-11-16',d=object(rows.find(e=>e.id===id)!.data);rows=merge(rows,changeActivity(rows,id,String(d.workoutId),'gentle',true));expect(object(rows.find(e=>e.id===id)!.data).videoUnavailable).toBe(true);expect(object(rows.find(e=>e.id===id)!.data).intensity).toBe('gentle');expect(workouts.every(w=>w.videoMinutes<30&&w.totalMinutes===30&&w.steps.length>0)).toBe(true);
});
it('учебный контекст инвестиций отделён от олимпиады и не получает календарь/задачи',()=>{
 const text=buildStudyContext({track:'investing',direction:'Инвестиционная грамотность',category:'Личные финансы',level:'С нуля',topic:'Бюджет',goal:'Посчитать учебный остаток',minutes:25,mode:'explanation',sources:[],previousSummary:'Мой итог'});expect(text).toContain('инвестиционной грамотности');expect(text).not.toContain('Я — профессионал');expect(text).toContain('виртуаль');
});
it('будущее повторение не списывается раньше своего дня даже после завершения урока',()=>{
 let rows=base(),s=first(rows);rows=merge(rows,finishSession(rows,p,s.id,lessons[0].id,lessons[0].questions.map(q=>q.correct),'Практика','','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z'));const r=rows.find(e=>e.kind==='task'&&object(e.data).sessionId===s.id&&object(e.data).offset===7)!;expect(()=>completeReview(rows,p,r.id,'Повторено','2026-11-17T03:00:00Z')).toThrow();
});
it('перенесённое занятие входит в две сессии целевой недели, а не добавляется третьим',()=>{
 let rows=base(),s=first(rows);rows=merge(rows,moveSession(rows,p,s.id,'2026-11-24',now));rows=merge(rows,createLearningWeek(rows,p,'2026-11-23',now));expect(sessionRows(rows,'2026-11-23')).toHaveLength(2);expect(sessionRows(rows,'2026-11-16')).toHaveLength(1);
});
it('перенос в уже полную неделю не создаёт третье автоматическое занятие',()=>{
 let rows=base(),s=first(rows);rows=merge(rows,createLearningWeek(rows,p,'2026-11-23',now));expect(()=>moveSession(rows,p,s.id,'2026-11-24',now)).toThrow('learning_week_full');
});
it('исправление даты реального занятия переносит25фактических минут в правильную неделю, сохраняя историю исправления',()=>{
 let rows=base(),s=first(rows);rows=merge(rows,finishSession(rows,p,s.id,lessons[0].id,lessons[0].questions.map(q=>q.correct),'Практика','','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z'));rows=merge(rows,moveSession(rows,p,s.id,'2026-11-23','2026-11-24T04:00:00Z'));
 const progress=rows.filter(e=>e.kind==='progress'&&object(e.data).taskId===s.taskId);expect(progress).toHaveLength(1);expect(object(progress[0].data).at).toBe('2026-11-23T03:00:00Z');expect(rows.some(e=>e.kind==='invest-date-correction')).toBe(true);
});
it('недоступность конкретного ролика сохраняется для других дней, а явная замена выбирает другой материал',()=>{
 let rows=activityTasks([],p,week);rows=merge(rows,changeActivity(rows,'activity:2026-11-16','dance-keoni','moderate',true));expect(rows.find(e=>e.id==='workout-status:dance-keoni')?.data).toMatchObject({unavailable:true});rows=merge(rows,changeActivity(rows,'activity:2026-11-18','yoga-adriene','gentle',false));expect(object(rows.find(e=>e.id==='workout-status:dance-keoni')!.data).unavailable).toBe(true);
});
it('поздняя отметка тренировки учитывает фактический день, а не неделю ввода',async()=>{
 const {balanceReport}=await import('../../src/features/balance/model');let rows=preparePlan([],p,now,week);rows=merge(rows,activityResult(rows,p,'2026-11-16','done',30,'Хорошо','2026-11-23T05:00:00Z'));expect(balanceReport(rows,p,readPlan(rows),week).areas.find(a=>a.id==='health')!.actual).toBe(30);expect(balanceReport(rows,p,readPlan(rows),'2026-11-23').areas.find(a=>a.id==='health')!.actual).toBe(0);
});
