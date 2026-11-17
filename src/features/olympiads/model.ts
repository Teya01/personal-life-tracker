import type {Entity,Json,Profile} from '../../domain/contracts';
import {object,preparePlan,readPlan} from '../planner/persistence';
import {addDays,dateAt,epoch,iso,localToInstant,subtract,weekOf} from '../planner/time';
import {catalog as initialCatalog,freshCatalog,directionFingerprint,type Catalog,type Direction} from './catalog';
import {attemptEnd,isAllowedStart} from './windows';
export const attemptId=(id:string)=>'olympiad-attempt:2026-27:'+id;
export const workId=(id:string)=>'olympiad-work:2026-27:'+id;
export const row=(id:string,kind:string,data:unknown,revision=0):Entity=>({id,kind,data:JSON.parse(JSON.stringify(data)) as Json,revision,deleted:false});
export const mergeEntities=(a:Entity[],b:Entity[])=>[...new Map([...a,...b].map(e=>[e.id,e])).values()];
export function currentCatalog(entities:Entity[]):Catalog{
 const saved=entities.find(e=>e.id==='olympiad-catalog'&&!e.deleted);return saved?saved.data as unknown as Catalog:initialCatalog;
}
export function stateOf(entities:Entity[],id:string){return entities.find(e=>e.id===attemptId(id)&&!e.deleted);}
export function studySessions(entities:Entity[],id:string,topicId:string):Entity[]{
 return entities.map((e,order)=>({e,order})).filter(({e})=>e.kind==='olympiad-session'&&!e.deleted&&object(e.data).olympiadId===id&&object(e.data).topicId===topicId).sort((a,b)=>String(object(b.e.data).at).localeCompare(String(object(a.e.data).at))||(b.e.revision===0?Number.MAX_SAFE_INTEGER:b.e.revision)-(a.e.revision===0?Number.MAX_SAFE_INTEGER:a.e.revision)||b.order-a.order).map(({e})=>e);
}
export function createPreparation(entities:Entity[],ids:string[],topicId:string,minutes:number):Entity[]{
 if(!Number.isSafeInteger(minutes)||minutes<45||minutes>60)throw Error('preparation_minutes');
 const catalog=currentCatalog(entities);
 return [...new Set(ids)].flatMap(id=>{const d=catalog.directions.find(d=>d.id===id),topic=d?.pathway.find(t=>t.id===topicId);if(!d||!topic)throw Error('preparation_topic');
  const taskId=`olympiad-prep:2026-27:${id}:${topicId}`;if(entities.some(e=>e.id===taskId))return [];
  const attempt=object(stateOf(entities,id)?.data||{}),last=d.windows.at(-1)!.end;
  return [row(taskId,'task',{id:taskId,title:`${d.name} · ${topic.title}`,minutes,remaining:minutes,priority:d.priority?3:1,deadline:typeof attempt.plannedStart==='string'&&attempt.status==='planned'?attempt.plannedStart:last,splittable:false,minBlock:45,dependsOn:[],state:'todo',category:'olympiad-prep',balanceAreaId:'growth',olympiadId:id,topicId})];
 });
}
function preparationDeadlines(entities:Entity[],id:string,deadline:string):Entity[]{
 return entities.filter(e=>e.kind==='task'&&!e.deleted&&e.id.startsWith('olympiad-prep:')&&object(e.data).olympiadId===id&&!['done','submitted'].includes(String(object(e.data).state))).map(e=>({...e,data:{...object(e.data),deadline}}));
}
export function availablePersonal(entities:Entity[],profile:Profile,now:string,start:string,end:string){
 const weeks:string[]=[];for(let week=weekOf(start,profile.timezone);week<=weekOf(end,profile.timezone);week=addDays(week,7)){if(weeks.length>=8)throw Error('window_too_long');weeks.push(week);}
 return weeks.flatMap(week=>readPlan(preparePlan(entities,profile,now,week))!.result.windows.filter(w=>w.kind==='personal'));
}
function taskForAttempt(entities:Entity[],course:Direction,start:string,end:string,active:number|null,started=false):Entity{
 const id=workId(course.id),previous=entities.find(e=>e.id===id),old=object(previous?.data||{});
 const effort=course.multiDay?active:course.durationMinutes;
 if(!Number.isSafeInteger(effort)||Number(effort)<1||Number(effort)>course.durationMinutes)throw Error('active_estimate');
 return row(id,'task',{...old,id,title:`${course.name} · ${course.multiDay?'активная работа':'попытка'}`,minutes:Number(old.minutes)||effort,remaining:started&&!course.multiDay&&old.state==='doing'&&old.notBefore===start?Number(old.remaining):effort,actualMinutes:Number(old.actualMinutes)||0,priority:course.priority?3:2,deadline:end,notBefore:start,splittable:course.multiDay,minBlock:course.multiDay?15:course.durationMinutes,dependsOn:[],state:started?'doing':'todo',category:'attempt',balanceAreaId:'growth',olympiadId:course.id,blockedReason:null},previous?.revision);
}
export function prepareAttempt(entities:Entity[],profile:Profile,catalog:Catalog,id:string,start:string,active:number|null,now:string):Entity[]{
 const course=catalog.directions.find(d=>d.id===id),previous=stateOf(entities,id),old=object(previous?.data||{});
 if(!course||old.participation!=='not-started')throw Error('attempt_status');
 if(!freshCatalog(catalog,now))throw Error('source_stale');
 if(old.status==='planned'&&typeof old.plannedStart==='string'&&epoch(old.plannedStart)<=epoch(now))throw Error('missed_attempt');
 start=iso(epoch(start));if(epoch(start)<=epoch(now)||!isAllowedStart(course,start))throw Error('attempt_window');
 const end=attemptEnd(start,course.durationMinutes,course.hardStop);
 if(course.multiDay&&(!Number.isSafeInteger(active)||Number(active)<15||Number(active)>course.durationMinutes))throw Error('active_estimate');
 // Temporarily remove this attempt's prior future reservation before validating a move.
 const oldTask=entities.find(e=>e.id===workId(id));
 const preparation=preparationDeadlines(entities,id,start);
 const temporary=mergeEntities(entities,[...preparation,{...previous!,data:{...old,status:'none'}},...(oldTask?[{...oldTask,data:{...object(oldTask.data),blockedReason:'not-applicable'}}]:[])]);
 const until=course.multiDay?iso(Math.min(epoch(end),epoch(start)+15*60000)):end;
 if(subtract([{start,end:until}],availablePersonal(temporary,profile,now,start,until)).length)throw Error('attempt_no_time');
 const attempt=row(attemptId(id),'olympiad-attempt',{...old,title:course.name,olympiadId:id,season:catalog.season,participation:'not-started',status:'planned',plannedStart:start,plannedEnd:end,multiDay:course.multiDay,activeWorkMinutes:course.multiDay?active:course.durationMinutes,durationMinutes:course.durationMinutes,hardStop:course.hardStop,taskId:workId(id),catalogFingerprint:directionFingerprint(course)},previous?.revision);
 const task=taskForAttempt(entities,course,start,end,active),next=mergeEntities(entities,[...preparation,attempt,task]);
 return [...preparation,attempt,task,...preparePlan(next,profile,now,weekOf(start,profile.timezone),'olympiad-plan')];
}
export function participationChanges(entities:Entity[],profile:Profile,id:string,participation:string,actualStart:string|null,officialResult:string,now:string,active:number|null=null):Entity[]{
 if(!['not-started','started','finished','unknown'].includes(participation)||officialResult.length>2000)throw Error('attempt_status');
 const previous=stateOf(entities,id),old=object(previous?.data||{}),course=currentCatalog(entities).directions.find(d=>d.id===id);if(!previous||!course)throw Error('attempt_missing');
 let status=participation==='not-started'?'none':participation,end=old.plannedEnd;
 let task=entities.find(e=>e.id===workId(id));
 if(participation==='started'){
  if(!actualStart||epoch(actualStart)>epoch(now)||!isAllowedStart(course,actualStart))throw Error('actual_start');
  actualStart=iso(epoch(actualStart));end=attemptEnd(actualStart,course.durationMinutes,course.hardStop);
  task=taskForAttempt(entities,course,actualStart,String(end),course.multiDay?active:course.durationMinutes,true);
 }else if(task){task={...task,data:{...object(task.data),...(participation==='finished'?{state:'done',remaining:0}:{}),blockedReason:'not-applicable'}};}
 const attempt={...previous,data:{...old,participation,status,actualStart:participation==='started'?actualStart:old.actualStart||null,plannedStart:old.plannedStart||actualStart||null,plannedEnd:end||null,taskId:workId(id),multiDay:course.multiDay,durationMinutes:course.durationMinutes,hardStop:course.hardStop,activeWorkMinutes:participation==='started'?(course.multiDay?active:course.durationMinutes):old.activeWorkMinutes||null,officialResult}} as Entity;
 const deadline=participation==='started'?actualStart!:course.windows.at(-1)!.end;
 const changes:Entity[]=[attempt,...(task?[task]:[]),...preparationDeadlines(entities,id,deadline)],plan=readPlan(entities);
 // The user supplies the real start: replace its unconfirmed reservation, retaining the old plan in history.
 if(participation==='started'&&plan&&(old.participation!=='started'||old.actualStart!==actualStart||!course.multiDay)){
  changes.push(row('active-plan','plan',{...plan,result:{...plan.result,blocks:plan.result.blocks.filter(b=>b.taskId!==workId(id)||b.state==='done')}},entities.find(e=>e.id==='active-plan')?.revision));
 }
 // Explicit confirmation of an unused attempt resolves its past reservation, with zero active time.
 if(participation==='not-started'&&plan){
  const blocks=plan.result.blocks.map(b=>b.taskId===workId(id)&&epoch(b.start)<epoch(now)&&b.state!=='done'?{...b,end:iso(Math.min(epoch(b.end),epoch(now))),state:'done' as const}:b);
  changes.push(row('active-plan','plan',{...plan,result:{...plan.result,blocks}},entities.find(e=>e.id==='active-plan')?.revision));
 }
 const next=mergeEntities(entities,changes);
 const calculation=plan||task?preparePlan(next,profile,now,plan?.weekStart||weekOf(now,profile.timezone),'olympiad-status'):[];
 // Undo sees the actual prior snapshot; its attempt guards keep participation changes authoritative.
 const history=calculation.map(e=>e.kind==='plan-history'?{...e,data:{...object(e.data),previous:plan as unknown as Json}}:e);
 return mergeEntities(changes,history);
}
export function saveStudyResult(entities:Entity[],profile:Profile,id:string,topicId:string,input:{summary:string;errors:string;score:string;mastered:boolean;repeatOn:string},now:string):Entity[]{
 const course=currentCatalog(entities).directions.find(d=>d.id===id);if(!course?.pathway.some(t=>t.id===topicId))throw Error('preparation_topic');
 if(!input.summary.trim()||input.summary.length>3000||input.errors.length>3000||input.score!==''&&(!Number.isFinite(Number(input.score))||Number(input.score)<0||Number(input.score)>100))throw Error('study_result');
 const session=row('olympiad-session:'+crypto.randomUUID(),'olympiad-session',{olympiadId:id,topicId,summary:input.summary,errors:input.errors,score:input.score===''?null:Number(input.score),mastered:input.mastered,at:now});
 const changes=[session];
 if(input.repeatOn){const notBefore=localToInstant(input.repeatOn,'09:00',profile.timezone);if(input.repeatOn<dateAt(now,profile.timezone))throw Error('repeat_date');changes.push(row('olympiad-repeat:'+crypto.randomUUID(),'task',{title:`${course.name} · повторение ошибки`,minutes:45,remaining:45,priority:course.priority?3:1,deadline:null,notBefore,splittable:false,minBlock:45,dependsOn:[],state:'todo',category:'olympiad-prep',balanceAreaId:'growth',olympiadId:id,topicId}));}
 return changes;
}
