import type {Entity,Profile,Task} from '../../domain/contracts';
import {object,prepareProgress} from '../planner/persistence';
import {addDays,dateAt,epoch,localToInstant,weekday,weekOf} from '../planner/time';
import {reviewDates} from './reviews';
import {grade,lessonAvailable,lessons} from './progress';
import {merge,row,planChanges} from './plans';
import {replaceFact} from './facts';
export {merge};
export type Session={id:string;week:string;date:string;taskId:string;lessonId:string|null;completedAt:string|null;run?:number};
export const sessionRows=(entities:Entity[],week:string)=>entities.filter(e=>e.kind==='invest-session'&&!e.deleted&&object(e.data).week===week).map(e=>({...object(e.data),id:e.id}) as unknown as Session).sort((a,b)=>a.id.localeCompare(b.id));
const closed=(e:Entity|undefined)=>e&&['done','submitted'].includes(String(object(e.data).state));
function task(id:string,title:string,minutes:number,date:string,profile:Profile,more:Record<string,unknown>={}){return row(id,'task',{id,title,minutes,remaining:minutes,minBlock:minutes,splittable:false,priority:2,state:'todo',category:'learning',workflow:'learning',balanceAreaId:'finance',dependsOn:[],notBefore:localToInstant(date,'09:00',profile.timezone),deadline:localToInstant(date,'23:59',profile.timezone),...more});}
function recalls(entities:Entity[],profile:Profile,s:Session){
 const dates=reviewDates(s.completedAt?dateAt(s.completedAt,profile.timezone):s.date),lesson=lessons.find(l=>l.id===s.lessonId);
 return dates.flatMap((date,i)=>{const id='invest-review:'+s.id+':'+[1,3,7][i]+(s.run?':r'+s.run:''),old=entities.find(e=>e.id===id);if(old?.deleted||closed(old))return [];const next=task(id,'Повторить · '+(lesson?.title||'инвестиционное занятие'),5,date,profile,{tag:'invest-review',sessionId:s.id,run:s.run||0,offset:[1,3,7][i],reviewDate:date,dependsOn:[s.taskId]});return [{...next,revision:old?.revision||0}];});
}
export function createLearningWeek(entities:Entity[],profile:Profile,week:string,now:string,dates:[string,string]=[addDays(week,1),addDays(week,3)]){
 if(weekday(week)!==1||dates.some(d=>d<week||d>addDays(week,6))||dates[0]===dates[1])throw Error('learning_dates');const changes:Entity[]=[];
 const existing=sessionRows(entities,week),usedDates=new Set(existing.map(s=>s.date)),candidates=[...dates,...Array.from({length:7},(_,i)=>addDays(week,i))].filter((d,i,all)=>all.indexOf(d)===i&&!usedDates.has(d));
 let index=1;for(let n=existing.length;n<2;n++){while(entities.some(e=>e.id==='invest-session:'+week+':'+index))index++;const id='invest-session:'+week+':'+index++,date=candidates.shift()!;const s:Session={id,week,date,taskId:'invest-task:'+id.slice('invest-session:'.length),lessonId:null,completedAt:null};changes.push(row(id,'invest-session',s),task(s.taskId,'Инвестиции · занятие '+(n+1),25,s.date,profile,{tag:'invest-session',sessionId:id}),...recalls(entities,profile,s));}

 return planChanges(entities,changes,profile,now,[...dates,...dates.flatMap(reviewDates)]);
}
function getSession(entities:Entity[],id:string){const e=entities.find(e=>e.id===id&&e.kind==='invest-session'&&!e.deleted);if(!e)throw Error('session_missing');const s={...object(e.data),id} as unknown as Session;if(!entities.some(e=>e.id===s.taskId&&!e.deleted))throw Error('task_missing');return {entity:e,s};}
export function finishSession(entities:Entity[],profile:Profile,id:string,lessonId:string,answers:number[],practice:string,summary:string,at:string,actualMinutes:number,now:string){
 const {entity,s}=getSession(entities,id);if(!lessonAvailable(entities,lessonId)||!practice.trim()||practice.length>3000||summary.length>3000||epoch(at)>epoch(now)||!Number.isSafeInteger(actualMinutes)||actualMinutes<1||actualMinutes>25||s.lessonId&&s.lessonId!==lessonId||s.completedAt&&s.completedAt!==at)throw Error('session_invalid');
 const result=grade(lessonId,answers),next={...s,lessonId,completedAt:at,week:weekOf(at,profile.timezone)},changes:Entity[]=[row('invest-assessment:'+crypto.randomUUID(),'invest-assessment',{sessionId:id,run:s.run||0,lessonId,answers,practice:practice.trim(),summary:summary.trim(),...result,at:now})];
 if(!s.completedAt){changes.push(...prepareProgress(entities,s.taskId,actualMinutes,0,at,'learning'));changes.push({...entity,data:JSON.parse(JSON.stringify(next))});}
 changes.push(...recalls(merge(entities,changes),profile,next));return planChanges(entities,changes,profile,now,[s.date,...reviewDates(s.date),dateAt(at,profile.timezone),...reviewDates(dateAt(at,profile.timezone))]);
}
export function moveSession(entities:Entity[],profile:Profile,id:string,date:string,now:string){
 const {entity,s}=getSession(entities,id);reviewDates(date);if(s.completedAt&&date>dateAt(now,profile.timezone))throw Error('future_fact');const targetWeek=weekOf(date+'T12:00:00Z',profile.timezone);if(!s.completedAt&&sessionRows(entities,targetWeek).filter(t=>t.id!==s.id).length>=2)throw Error('learning_week_full');const next={...s,date,week:targetWeek,...(s.completedAt?{completedAt:localToInstant(date,new Intl.DateTimeFormat('en-GB',{timeZone:profile.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(s.completedAt)),profile.timezone)}:{})};if(next.completedAt&&epoch(next.completedAt)>epoch(now))throw Error('future_fact');
 const oldTask=entities.find(e=>e.id===s.taskId)!,changes:Entity[]=[{...entity,data:JSON.parse(JSON.stringify(next))}];if(!s.completedAt)changes.push({...task(s.taskId,String(object(oldTask.data).title),25,date,profile,{...object(oldTask.data),notBefore:localToInstant(date,'09:00',profile.timezone),deadline:localToInstant(date,'23:59',profile.timezone)}),revision:oldTask.revision});
 if(s.completedAt&&next.completedAt!==s.completedAt){for(const e of entities.filter(e=>e.kind==='progress'&&!e.deleted&&object(e.data).taskId===s.taskId))changes.push({...e,data:{...object(e.data),at:next.completedAt}});changes.push(row('invest-date-correction:'+crypto.randomUUID(),'invest-date-correction',{sessionId:id,from:s.completedAt,to:next.completedAt,at:now}));}
 changes.push(...recalls(entities,profile,next));return planChanges(entities,changes,profile,now,[s.date,...reviewDates(s.date),date,...reviewDates(date)]);
}
export function completeReview(entities:Entity[],profile:Profile,id:string,note:string,now:string){
 const t=entities.find(e=>e.id===id&&!e.deleted&&object(e.data).tag==='invest-review');if(!t||object(t.data).blockedReason==='not-applicable'||String(object(t.data).reviewDate)>dateAt(now,profile.timezone)||!getSession(entities,String(object(t.data).sessionId)).s.completedAt||note.length>3000)throw Error('review_invalid');if(closed(t))return [];
 return planChanges(entities,[...prepareProgress(entities,id,5,0,now,'learning'),row('invest-recall:'+id,'invest-recall',{taskId:id,note,at:now})],profile,now,[String(object(t.data).reviewDate)]);
}
export function correctSessionMinutes(entities:Entity[],profile:Profile,id:string,minutes:number,now:string){
 const {s}=getSession(entities,id);if(!s.completedAt||minutes<1)throw Error('session_invalid');return planChanges(entities,replaceFact(entities,s.taskId,minutes,s.completedAt,now),profile,now,[dateAt(s.completedAt,profile.timezone)]);
}
export function reopenReview(entities:Entity[],profile:Profile,id:string,now:string){
 const t=entities.find(e=>e.id===id&&!e.deleted&&object(e.data).tag==='invest-review');if(!t)throw Error('review_invalid');const note=entities.find(e=>e.id==='invest-recall:'+id&&!e.deleted),changes=replaceFact(entities,id,null,now,now),s=getSession(entities,String(object(t.data).sessionId)).s;if(Number(object(t.data).run||0)!==Number(s.run||0))for(const e of changes)if(e.id===id)e.data={...object(e.data),blockedReason:'not-applicable'};return planChanges(entities,[...changes,...(note?[{...note,deleted:true}]:[])],profile,now,[String(object(t.data).reviewDate)]);
}

export function reopenSession(entities:Entity[],profile:Profile,id:string,now:string){
 const {entity,s}=getSession(entities,id);if(!s.completedAt)throw Error('session_invalid');const changes=replaceFact(entities,s.taskId,null,now,now),next={...s,completedAt:null,lessonId:null,run:(s.run||0)+1,week:weekOf(s.date+'T12:00:00Z',profile.timezone)};changes.push({...entity,data:JSON.parse(JSON.stringify(next))});for(const e of entities.filter(e=>e.kind==='task'&&!e.deleted&&object(e.data).sessionId===id&&object(e.data).tag==='invest-review'&&!closed(e)))changes.push({...e,data:{...object(e.data),blockedReason:'not-applicable'}});return planChanges(entities,changes,profile,now,[s.date,...reviewDates(dateAt(s.completedAt,profile.timezone))]);
}
export function moveReview(entities:Entity[],profile:Profile,id:string,date:string,now:string){
 reviewDates(date);const task=entities.find(e=>e.id===id&&!e.deleted&&object(e.data).tag==='invest-review');if(!task||closed(task)||object(task.data).blockedReason==='not-applicable'||date<dateAt(now,profile.timezone))throw Error('review_invalid');const d=object(task.data),s=getSession(entities,String(d.sessionId)).s;if(!s.completedAt||date<=dateAt(s.completedAt,profile.timezone))throw Error('review_invalid');return planChanges(entities,[{...task,data:{...d,reviewDate:date,notBefore:localToInstant(date,'09:00',profile.timezone),deadline:localToInstant(date,'23:59',profile.timezone)}}],profile,now,[String(d.reviewDate),date]);
}
