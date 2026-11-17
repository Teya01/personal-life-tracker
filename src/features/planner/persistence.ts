import type {Block,Entity,Json,PlanResult,Profile,SourceEvent,Task,Window,ProtectedTime} from '../../domain/contracts';
import {activityTasks} from '../activity/model';
import {recordProgress} from './progress';
import {schedule} from './schedule';
import {addDays,clip,dateAt,duration,epoch,iso,localToInstant,overlaps,weekOf,subtract} from './time';
import {buildDay,reserveWindows,workUsage} from './windows';
import {completionOf,diagnoseTasks,heldMinutes} from './constraints';

export type StoredPlan={version:1;weekStart:string;createdAt:string;historyId:string;result:PlanResult};
type History={previous:StoredPlan|null;next:StoredPlan;reverted:boolean;cause?:string;affectedWeeks?:string[];previousBlocks?:Block[]};
export const object=(value:Json):Record<string,Json>=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Json;
const row=(id:string,kind:string,data:unknown,revision=0):Entity=>({id,kind,revision,deleted:false,data:json(data)});
export function readPlan(entities:Entity[]):StoredPlan|null{
  const e=entities.find(e=>e.id==='active-plan'&&e.kind==='plan'&&!e.deleted);if(!e)return null;
  const d=object(e.data);if(d.version!==1||typeof d.weekStart!=='string'||typeof d.historyId!=='string'||!d.result||typeof d.result!=='object')throw Error('invalid_saved_plan');
  const result=d.result as unknown as PlanResult;
  if(!Array.isArray(result.blocks)||!Array.isArray(result.unplaced)||!Array.isArray(result.protected)||!Array.isArray(result.windows)||!Array.isArray(result.conflicts))throw Error('invalid_saved_plan');
  for(const b of result.blocks)if(!b||typeof b.id!=='string'||typeof b.taskId!=='string'||typeof b.locked!=='boolean'||epoch(b.end)<=epoch(b.start))throw Error('invalid_saved_plan');
  return d as unknown as StoredPlan;
}
export function readWeekPlan(entities:Entity[],week:string,active=readPlan(entities)):StoredPlan|null{
  if(active?.weekStart===week)return active;
  const candidates:{plan:StoredPlan;at:string;revision:number;order:number}[]=[];
  for(const [order,e] of entities.entries()){
    if(e.kind!=='plan-history'||e.deleted)continue;const history=e.data as unknown as History;
    const add=(plan:StoredPlan|null)=>{if(plan?.weekStart===week)candidates.push({plan,at:history.next.createdAt,revision:e.revision===0?Number.MAX_SAFE_INTEGER:e.revision,order});};
    add(history.previous);if(!history.reverted)add(history.next);
  }
  return candidates.sort((a,b)=>b.at.localeCompare(a.at)||b.revision-a.revision||b.order-a.order)[0]?.plan||null;
}
export function readTasks(entities:Entity[]):Task[]{
  return entities.filter(e=>e.kind==='task'&&!e.deleted).map(e=>({...object(e.data),id:e.id} as unknown as Task));
}
function readEvents(entities:Entity[]):SourceEvent[]{return entities.filter(e=>e.kind==='source-event'&&!e.deleted&&!object(e.data).inactiveSource).map(e=>object(e.data) as unknown as SourceEvent);}
const readRoutines=(entities:Entity[])=>entities.filter(e=>e.kind==='routine-reservation'&&!e.deleted).map(e=>object(e.data) as unknown as ProtectedTime);
// Historical snapshots contain their own week, not repeated copies of the entire scheduling context.
export function compactPlan(plan:StoredPlan|null,entities:Entity[]):StoredPlan|null{
 if(!plan)return null;const zone=(entities.find(e=>e.kind==='profile'&&!e.deleted)?.data as unknown as Profile|undefined)?.timezone||'Asia/Novosibirsk',start=epoch(localToInstant(plan.weekStart,'00:00',zone)),end=epoch(localToInstant(addDays(plan.weekStart,7),'00:00',zone)),tasks=new Map(readTasks(entities).map(t=>[t.id,t]));
 return {...plan,result:{...plan.result,blocks:plan.result.blocks.filter(b=>epoch(b.start)>=start&&epoch(b.start)<end),unplaced:plan.result.unplaced.filter(u=>{const t=tasks.get(u.taskId);return !t?.workflow||(!t.notBefore||epoch(t.notBefore)<end)&&(!t.deadline||epoch(t.deadline)>=start);})}};
}
// Explicit transfers supersede unstarted forecasts; their original calendar remains in before-history.
export function retireUnstarted(entities:Entity[],changes:Entity[],now:string){
 const plan=readPlan(entities);if(!plan)return [];const ids=new Set(changes.filter(e=>e.kind==='task'&&!e.deleted&&object(e.data).workflow&&entities.some(old=>old.id===e.id&&(object(old.data).notBefore!==object(e.data).notBefore||object(old.data).deadline!==object(e.data).deadline))&&!['done','submitted','doing'].includes(String(object(e.data).state))&&!Number(object(e.data).actualMinutes)).map(e=>e.id));
 return ids.size?[row('active-plan','plan',{...plan,result:{...plan.result,blocks:plan.result.blocks.filter(b=>!ids.has(b.taskId)||['doing','done'].includes(b.state||''))}},entities.find(e=>e.id==='active-plan')?.revision)]:[];
}
export function preparePlan(entities:Entity[],profile:Profile,now:string,weekStart=weekOf(now,profile.timezone),cause='manual',options:{activity?:boolean}={}):Entity[]{
  const generated=options.activity===false?[]:activityTasks(entities,profile,weekStart);entities=[...entities,...generated];
  const previous=readPlan(entities),historyId='plan-history:'+crypto.randomUUID();
  const attempts:Block[]=entities.filter(e=>e.kind==='olympiad-attempt'&&!e.deleted).flatMap(e=>{const d=object(e.data),task=entities.find(t=>t.id===d.taskId&&!t.deleted);return task&&d.multiDay===false&&['planned','started'].includes(String(d.status))&&typeof d.plannedStart==='string'&&typeof d.plannedEnd==='string'?[{id:'attempt-block:'+e.id+':'+(d.status==='started'&&typeof d.actualStart==='string'?d.actualStart:d.plannedStart),taskId:task.id,start:d.status==='started'&&typeof d.actualStart==='string'?d.actualStart:d.plannedStart,end:d.plannedEnd,locked:true,state:d.status==='started'?'doing':'planned'} as Block]:[];});
  const cutoff=epoch(localToInstant(addDays(weekOf(now,profile.timezone),-14),'00:00',profile.timezone)),selectedStart=epoch(localToInstant(weekStart,'00:00',profile.timezone)),selectedEnd=epoch(localToInstant(addDays(weekStart,7),'00:00',profile.timezone)),allTasks=readTasks(entities),keptTasks=allTasks.filter(t=>!t.workflow||!t.deadline||epoch(t.deadline)>=cutoff||epoch(t.deadline)>=selectedStart&&epoch(t.deadline)<selectedEnd),keptIds=new Set(keptTasks.map(t=>t.id)),historical=readWeekPlan(entities,weekStart)?.result.blocks||[],context=[...new Map([...(previous?.result.blocks||[]),...historical].map(b=>[b.id,b])).values()].filter(b=>!allTasks.some(t=>t.id===b.taskId&&t.workflow)||keptIds.has(b.taskId));
  const result=schedule({profile,tasks:keptTasks,removedTaskIds:entities.filter(e=>e.kind==='task'&&e.deleted).map(e=>e.id),locked:attempts,previous:context,previousProtection:previous?.result.protected,events:readEvents(entities),routines:readRoutines(entities),now,weekStart});
  const next:StoredPlan={version:1,weekStart,createdAt:now,historyId,result};
  return [...generated,row('active-plan','plan',next,entities.find(e=>e.id==='active-plan')?.revision),row(historyId,'plan-history',{previous:compactPlan(previous,entities),next:compactPlan(next,entities),reverted:false,cause,affectedWeeks:[...new Set([previous?.weekStart||weekStart,weekStart])],previousBlocks:(previous?.result.blocks||[]).filter(b=>[previous?.weekStart||weekStart,weekStart].includes(weekOf(b.start,profile.timezone)))})];
}
export function prepareProgress(entities:Entity[],taskId:string,actual:number,remaining:number,now:string,workflow?:'activity'|'learning'):Entity[]{
  const entity=entities.find(e=>e.id===taskId&&e.kind==='task'&&!e.deleted);if(!entity)throw Error('task_missing');
  if(object(entity.data).workflow&&object(entity.data).workflow!==workflow)throw Error('workflow_only');
  const next=recordProgress({...object(entity.data),id:taskId} as unknown as Task,actual,remaining);
  const changes=[{...entity,data:json({...object(entity.data),...next,...(next.passiveAfter&&remaining===0?{completedAt:now}:{})})}];
  const plan=readPlan(entities);
  if(plan){
    const blocks=plan.result.blocks.flatMap(b=>{
      if(b.taskId!==taskId)return [b];
      if(epoch(b.end)<=epoch(now))return [{...b,state:'done' as const}];
      if(remaining===0){if(epoch(b.start)<epoch(now))return [{...b,end:iso(epoch(now)),state:'done' as const}];return [];}
      return [b];
    });
    changes.push(row('active-plan','plan',{...plan,result:{...plan.result,blocks}},entities.find(e=>e.id==='active-plan')?.revision));
  }
  changes.push(row('progress:'+crypto.randomUUID(),'progress',{taskId,actualMinutes:actual,remaining,at:now}));return changes;
}
export function prepareUndo(entities:Entity[],profile:Profile,now:string):Entity[]{
  const current=readPlan(entities);if(!current)throw Error('nothing_to_undo');
  const historyEntity=entities.find(e=>e.id===current.historyId&&e.kind==='plan-history'&&!e.deleted);
  const history=historyEntity?.data as unknown as History|undefined;if(!history||history.reverted)throw Error('nothing_to_undo');
  const tasks=readTasks(entities),byTask=new Map(tasks.map(t=>[t.id,t])),clock=epoch(now);
  const movedByLastChange=(b:Block)=>history.cause==='move'&&history.next.result.blocks.some(next=>next.id===b.id&&next.start===b.start&&next.end===b.end&&next.locked===b.locked)&&history.previous?.result.blocks.some(old=>old.id===b.id&&(old.start!==b.start||old.end!==b.end||old.locked!==b.locked));
  const outside=(b:Block)=>Boolean(history.affectedWeeks&&!history.affectedWeeks.includes(weekOf(b.start,profile.timezone)));
  const immutable=(b:Block)=>outside(b)||epoch(b.start)<=clock||b.state==='doing'||b.state==='done'||b.locked&&!movedByLastChange(b);
  const allowedAttempt=(block:Block)=>{
    const task=byTask.get(block.taskId);if(task?.category!=='attempt')return true;
    const attempt=entities.find(e=>e.kind==='olympiad-attempt'&&!e.deleted&&object(e.data).taskId===task.id),state=object(attempt?.data||null);
    return Boolean(!task.blockedReason&&['planned','started'].includes(String(state.status))&&task.notBefore&&epoch(block.start)>=epoch(task.notBefore)&&task.deadline&&epoch(block.end)<=epoch(task.deadline)&&(task.splittable||epoch(block.start)===epoch(task.notBefore)&&epoch(block.end)===epoch(task.deadline)));
  };
  const keepFact=(b:Block)=>epoch(b.start)<=clock||b.state==='doing'||b.state==='done';
  const futureAllowed=(b:Block)=>{const t=byTask.get(b.taskId);if(!t)return b.locked&&!entities.some(e=>e.id===b.taskId&&e.deleted);return Boolean(!t.blockedReason&&(!t.notBefore||epoch(b.start)>=epoch(t.notBefore))&&(!t.deadline||epoch(b.end)<=epoch(t.deadline))&&(t.category==='attempt'?allowedAttempt(b):!['done','submitted'].includes(t.state)));};
  let blocks=current.result.blocks.filter(b=>immutable(b)&&(keepFact(b)||futureAllowed(b))).map(b=>({...b}));
  const held=(id:string)=>blocks.filter(b=>b.taskId===id&&b.state!=='done'&&epoch(b.end)>clock).reduce((n,b)=>n+(epoch(b.end)-Math.max(clock,epoch(b.start)))/60000,0);
  for(const old of history.previousBlocks||history.previous?.result.blocks||[]){
    const task=byTask.get(old.taskId);if(epoch(old.start)<=clock||old.state==='doing'||old.state==='done'||!task||Boolean(task.blockedReason)||Boolean(task.routineRef)||Boolean(task.notBefore&&epoch(old.start)<epoch(task.notBefore))||Boolean(task.deadline&&epoch(old.end)+(task.passiveAfter?.minutes||0)*60000>epoch(task.deadline))||!allowedAttempt(old)||task.state==='done'||task.state==='submitted'||task.state==='needs-review')continue;
    if(blocks.some(b=>b.id===old.id||overlaps(b,old)))continue;
    const remaining=Math.max(0,task.remaining-held(task.id)),take=Math.min(remaining,duration(old));
    if(take<=0||!task.splittable&&take<duration(old)||task.splittable&&take<task.minBlock)continue;
    blocks.push({...old,locked:history.cause==='move'?old.locked:false,end:iso(epoch(old.start)+take*60000)});
  }
  const blocked=new Set<string>();let changed=true;
  while(changed){
    changed=false;
    for(const block of blocks){
      if(keepFact(block)||immutable(block)&&!byTask.get(block.taskId)?.routineRef)continue;const task=byTask.get(block.taskId)!;
      if(task.dependsOn.some(id=>epoch(block.start)<completionOf(byTask.get(id),blocks,clock))){
        blocked.add(task.id);blocks=blocks.filter(b=>b.taskId!==task.id||keepFact(b));changed=true;break;
      }
    }
  }
  blocks.sort((a,b)=>epoch(a.start)-epoch(b.start)||a.id.localeCompare(b.id));
  const result:PlanResult={blocks,unplaced:[],windows:[],protected:[],conflicts:[]};
  const weekStart=history.previous?.weekStart||current.weekStart,free:Window[]=[];
  for(let day=0;day<7;day++){
    const date=addDays(weekStart,day),availability=buildDay(profile,date,readEvents(entities),blocks,{notBefore:now,preserved:current.result.protected,routines:readRoutines(entities)});
    result.protected.push(...availability.protected);result.conflicts.push(...availability.conflicts);
    for(const b of blocks)for(const p of availability.protected)if(overlaps(b,p)&&byTask.get(b.taskId)?.routineRef!==p.id)result.conflicts.push({date,reason:'overlap',ids:[b.id,p.id]});
    free.push(...availability.windows.flatMap(w=>{const value=clip(w,Math.ceil(clock/60000)*60000,Infinity);return value?[{...value,kind:w.kind==='personal'?'personal' as const:'work' as const}]:[];}));
  }
  const urgent=workUsage(profile,blocks.filter(b=>{const task=byTask.get(b.taskId);return Boolean(task?.urgent)&&(task?.category||'work')==='work';}),weekStart);
  result.windows=reserveWindows(free,profile,urgent);
  result.conflicts.push(...diagnoseTasks(profile,tasks,blocks,clock));
  for(const task of tasks){if(task.state==='done'||task.state==='submitted')continue;const remaining=Math.max(0,task.remaining-heldMinutes(task.id,blocks,clock));if(remaining)result.unplaced.push({taskId:task.id,minutes:remaining,reason:blocked.has(task.id)?'dependency':'not-planned'});}
  const restored:StoredPlan={...current,weekStart,createdAt:now,result};
  return [row('active-plan','plan',restored,entities.find(e=>e.id==='active-plan')?.revision),{...historyEntity!,data:json({...history,reverted:true})}];
}
export function planMovements(previous:StoredPlan|null,next:StoredPlan){
  const before=previous?.result.blocks||[],after=next.result.blocks;
  return [...new Set([...before,...after].map(b=>b.taskId))].sort().flatMap(taskId=>{
    const times=(blocks:Block[])=>blocks.filter(b=>b.taskId===taskId).map(b=>({start:b.start,end:b.end})).sort((a,b)=>epoch(a.start)-epoch(b.start));
    const oldTimes=times(before),newTimes=times(after);
    return JSON.stringify(oldTimes)===JSON.stringify(newTimes)?[]:[{taskId,before:oldTimes,after:newTimes}];
  });
}

// A user-selected future time is a fixed constraint for the existing scheduler.
export function prepareMove(entities:Entity[],profile:Profile,blockId:string,start:string,now:string):Entity[]{
  const previous=readPlan(entities),block=previous?.result.blocks.find(b=>b.id===blockId);
  if(!previous||!block||epoch(block.start)<=epoch(now)||['doing','done','needs-review'].includes(block.state||''))throw Error('immutable_block');
  const task=readTasks(entities).find(t=>t.id===block.taskId);if(!task)throw Error('task_missing');
  if(task.workflow)throw Error('workflow_only');
  if(task.routineRef||task.beforeRoutine||task.passiveAfter)throw Error('process_move_only');
  if(task.category==='attempt')throw Error('attempt_move_only');
  const moved={...block,start,end:iso(epoch(start)+duration(block)*60000),locked:true};
  if(epoch(start)<=epoch(now)||dateAt(start,profile.timezone)<previous.weekStart||epoch(moved.end)>epoch(localToInstant(addDays(previous.weekStart,7),'00:00',profile.timezone)))throw Error('outside_week');
  const immutable=previous.result.blocks.filter(b=>b.id!==block.id&&(b.locked||epoch(b.start)<=epoch(now)||b.state==='done'||b.state==='doing'));
  const availability=buildDay(profile,dateAt(start,profile.timezone),readEvents(entities),immutable,{notBefore:now,preserved:previous.result.protected,routines:readRoutines(entities)});
  const tasks=readTasks(entities),byTask=new Map(tasks.map(t=>[t.id,t]));
  const urgent=previous.result.blocks.filter(b=>b.id!==blockId&&byTask.get(b.taskId)?.urgent&&(byTask.get(b.taskId)?.category||'work')==='work');
  if(task.urgent&&(task.category||'work')==='work')urgent.push(moved);
  const used=workUsage(profile,urgent,previous.weekStart);
  const windows=reserveWindows(availability.windows.map(w=>({...w,kind:w.kind==='personal'?'personal':'work'})),profile,used);
  const allowed=windows.filter(w=>(task.category||'work')==='work'?w.kind==='work'||Boolean(task.urgent)&&w.kind==='reserve':w.kind==='personal');
  if(subtract([moved],allowed).length||previous.result.protected.some(p=>overlaps(moved,p)))throw Error('protected_time');
  const result=schedule({profile,tasks:readTasks(entities),removedTaskIds:entities.filter(e=>e.kind==='task'&&e.deleted).map(e=>e.id),locked:[moved],previous:previous.result.blocks.filter(b=>b.id!==blockId),previousProtection:previous.result.protected,events:readEvents(entities),routines:readRoutines(entities),now,weekStart:previous.weekStart});
  if(result.conflicts.some(c=>c.ids.includes(blockId)))throw Error('move_conflict');
  const historyId='plan-history:'+crypto.randomUUID(),next:StoredPlan={...previous,createdAt:now,historyId,result};
  return [row('active-plan','plan',next,entities.find(e=>e.id==='active-plan')?.revision),row(historyId,'plan-history',{previous:compactPlan(previous,entities),next:compactPlan(next,entities),reverted:false,cause:'move',affectedWeeks:[previous.weekStart],previousBlocks:compactPlan(previous,entities)?.result.blocks||[]})];
}
