import type {Entity,Profile,Reminder,SourceEvent} from '../src/domain/contracts';
import {object} from '../src/features/planner/persistence';
import {stableId} from '../src/features/study/types';
import {addDays,dateAt,epoch,interval,iso,localToInstant} from '../src/features/planner/time';
import {blockingEvents,sourceInterval} from '../src/features/planner/windows';
export type PlannedReminder=Reminder&{offset:number;title:string;semanticId:string};
export function deriveReminders(entities:Entity[],profile:Profile):PlannedReminder[]{
 const active=entities.filter(e=>!e.deleted),byId=new Map(active.map(e=>[e.id,e])),plan=byId.get('active-plan'),result:PlannedReminder[]=[];
 const add=(id:string,revision:number,kind:Reminder['kind'],at:string,offsets:number[],title:string,occurrence='')=>{
  if(!Number.isFinite(Date.parse(at)))return;
  for(const offset of offsets){const semanticId=stableId('r',JSON.stringify([id,kind,at,offset,occurrence]));result.push({id:semanticId+':'+revision,semanticId,entityId:id,entityRevision:revision,kind,offset,title:title.slice(0,200),due:iso(epoch(at)-offset*60000),relevantUntil:iso(epoch(at)),status:'queued'});}
 };
 if(plan){const saved=object(object(plan.data).result),blocks=Array.isArray(saved.blocks)?saved.blocks:[];
  for(const raw of blocks){const block=object(raw),task=byId.get(String(block.taskId));if(!task||task.kind!=='task')continue;const d=object(task.data);
   if(['done','submitted','needs-review'].includes(String(d.state))||d.blockedReason||d.category==='attempt'||block.state==='done'||block.state==='needs-review'||Number(d.remaining)<=0)continue;
   add(task.id,Math.max(task.revision,plan.revision),'task',String(block.start),[profile.notifications.taskMinutesBefore],String(d.title||'Задача'),String(block.id));
  }
  for(const raw of Array.isArray(saved.protected)?saved.protected:[]){const p=object(raw);if((p.kind==='activity'&&!entities.some(e=>e.kind==='task'&&object(e.data).routineRef===p.id))||p.kind==='weekly-review')add(String(p.id),plan.revision,'task',String(p.start),[profile.notifications.taskMinutesBefore],String(p.label||'Движение'));}
 }
 for(const e of active){const d=object(e.data);
  if(e.kind==='homework'&&d.submitted===false&&!d.notApplicable&&!d.sourceReview&&!(d.kind==='team'&&d.teamReady))add(e.id,e.revision,'homework',String(d.officialDeadline),profile.notifications.homeworkMinutesBefore,String(d.title||'Домашнее задание'));
  if(e.kind==='olympiad-attempt'&&d.status==='planned')add(e.id,e.revision,'attempt',String(d.plannedStart),profile.notifications.attemptMinutesBefore,String(d.title||'Олимпиадная попытка'));
 }
 return result;
}
export function studyEvents(entities:Entity[]):SourceEvent[]{return entities.filter(e=>e.kind==='source-event'&&!e.deleted&&!object(e.data).inactiveSource).map(e=>object(e.data) as SourceEvent);}
function sleepWindow(date:string,profile:Profile,events:SourceEvent[]){
 const late=blockingEvents(profile,events).some(e=>e.kind==='seminar'&&epoch(sourceInterval(e).end)===epoch(localToInstant(date,profile.sleep.lateSeminarEnd,profile.timezone)));
 const sleep=late?profile.sleep.afterLateSeminar:profile.sleep.normal;
 return interval(date,sleep.start,sleep.end,profile.timezone);
}
export function isQuiet(now:string,profile:Profile,events:SourceEvent[]):boolean{
 const date=dateAt(now,profile.timezone);return [-1,0].some(offset=>{const sleep=sleepWindow(addDays(date,offset),profile,events);return epoch(now)>=epoch(sleep.start)&&epoch(now)<epoch(sleep.end);});
}
export function deliveryWindow(now:string,relevantUntil:string,profile:Profile,events:SourceEvent[]):{action:'skip'}|{action:'defer';next:string}|{action:'send';ttl:number;expiresAt:string}{
 const clock=epoch(now),until=epoch(relevantUntil);if(clock>=until)return {action:'skip'};
 const date=dateAt(now,profile.timezone),sleeps=[-1,0,1,2].map(d=>sleepWindow(addDays(date,d),profile,events));
 const quiet=sleeps.find(s=>clock>=epoch(s.start)&&clock<epoch(s.end));if(quiet)return epoch(quiet.end)>=until?{action:'skip'}:{action:'defer',next:quiet.end};
 const nextQuiet=Math.min(...sleeps.filter(s=>epoch(s.start)>clock).map(s=>epoch(s.start))),expires=Math.min(until,nextQuiet,clock+120000);
 const ttl=Math.floor((expires-clock)/1000);return ttl<1?{action:'skip'}:{action:'send',ttl,expiresAt:iso(clock+ttl*1000)};
}
