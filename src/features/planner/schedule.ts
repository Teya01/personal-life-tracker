import type {Block,PlanInput,PlanResult,Task,Window} from '../../domain/contracts';
import {addDays,clip,dateAt,duration,epoch,interval,iso,localToInstant,overlaps,subtract,weekOf,coalesce} from './time';
import {buildDay,reserveWindows,workUsage} from './windows';
import {diagnoseTasks} from './constraints';

const closed=(t:Task)=>t.state==='done'||t.state==='submitted';
const byId=(a:{id:string},b:{id:string})=>a.id<b.id?-1:a.id>b.id?1:0;
function effectiveRanks(tasks:Task[]){
  const byTask=new Map(tasks.map(t=>[t.id,t]));
  const ranks=new Map(tasks.map(t=>[t.id,{urgent:Number(Boolean(t.urgent)),deadline:t.deadline?epoch(t.deadline):Infinity,priority:t.priority}]));
  for(const task of tasks){
    const inherited=ranks.get(task.id)!,stack=[...task.dependsOn],seen=new Set<string>();
    while(stack.length){const id=stack.pop()!;if(seen.has(id))continue;seen.add(id);const parent=byTask.get(id);if(!parent)continue;
      const rank=ranks.get(id)!;rank.urgent=Math.max(rank.urgent,inherited.urgent);rank.deadline=Math.min(rank.deadline,inherited.deadline);rank.priority=Math.max(rank.priority,inherited.priority);stack.push(...parent.dependsOn);
    }
  }
  return (a:Task,b:Task)=>{const left=ranks.get(a.id)!,right=ranks.get(b.id)!;return right.urgent-left.urgent||left.deadline-right.deadline||right.priority-left.priority||byId(a,b);};
}
export function schedule(input:PlanInput):PlanResult{
  const {profile,now}=input,clock=epoch(now),zone=profile.timezone;
  const week=input.weekStart||weekOf(now,zone),tasks=[...input.tasks].sort(byId),byTask=new Map(tasks.map(t=>[t.id,t]));
  if(byTask.size!==tasks.length)throw Error('duplicate_task');
  const compare=effectiveRanks(tasks);
  const start=epoch(localToInstant(week,'00:00',zone)),end=epoch(localToInstant(addDays(week,7),'00:00',zone));
  const result:PlanResult={blocks:[],unplaced:[],windows:[],protected:[],conflicts:[]};
  const fixed=new Map<string,Block>(),removed=new Set(input.removedTaskIds||[]);
  const cancelled=(b:Block)=>{const task=byTask.get(b.taskId);return epoch(b.start)>clock&&(!task?removed.has(b.taskId)||!b.locked:task.blockedReason==='not-applicable'||task.blockedReason==='storage-review'||Boolean(task.workflow&&(task.notBefore&&epoch(b.start)<epoch(task.notBefore)||task.deadline&&epoch(b.end)>epoch(task.deadline)))||closed(task)&&task.category!=='attempt'||Boolean(task.category==='attempt'&&(task.blockedReason==='not-applicable'||task.notBefore&&epoch(task.notBefore)!==epoch(b.start)&&!task.splittable)));};
  for(const b of input.previous||[])if(!cancelled(b)&&(b.locked||epoch(b.start)<=clock||b.state==='doing'||b.state==='done'||epoch(b.start)<start||epoch(b.start)>=end))fixed.set(b.id,{...b});
  for(const b of input.locked)if(!cancelled({...b,locked:true}))fixed.set(b.id,{...b,locked:true});
  const uncertain=new Set<string>();
  for(const b of fixed.values()){
    if(epoch(b.end)<=epoch(b.start))throw Error('invalid_block');
    if(epoch(b.end)<=clock&&b.state!=='done'&&!closed(byTask.get(b.taskId)||{state:'todo'} as Task)){b.state='needs-review';uncertain.add(b.taskId);}
  }
  result.blocks=Array.from(fixed.values()).sort((a,b)=>epoch(a.start)-epoch(b.start)||byId(a,b));
  for(let i=0;i<result.blocks.length;i++)for(let j=i+1;j<result.blocks.length;j++)if(overlaps(result.blocks[i],result.blocks[j]))result.conflicts.push({date:dateAt(result.blocks[i].start,zone),reason:'overlap',ids:[result.blocks[i].id,result.blocks[j].id]});
  let free:Window[]=[];
  for(let day=0;day<7;day++){
    const date=addDays(week,day),availability=buildDay(profile,date,input.events||[],result.blocks,{notBefore:now,preserved:input.previousProtection,routines:input.routines});
    result.protected.push(...availability.protected);result.conflicts.push(...availability.conflicts);
    for(const b of result.blocks)for(const p of availability.protected)if(overlaps(b,p)&&byTask.get(b.taskId)?.routineRef!==p.id)result.conflicts.push({date,reason:'overlap',ids:[b.id,p.id]});
    free.push(...availability.windows.flatMap(w=>{const value=clip(w,Math.ceil(clock/60000)*60000,end);return value?[{...value,kind:w.kind==='personal'?'personal' as const:'work' as const}]:[];}));
  }
  for(const t of tasks.filter(t=>t.routineRef&&!closed(t)&&!t.blockedReason)){
    const routine=result.protected.find(p=>p.id===t.routineRef);if(!routine||epoch(routine.start)<clock||result.blocks.some(b=>b.taskId===t.id))continue;
    if(t.minutes+(t.passiveAfter?.minutes||0)>duration(routine)){result.unplaced.push({taskId:t.id,minutes:t.remaining,reason:'routine-size'});continue;}
    result.blocks.push({id:'routine:'+t.id,taskId:t.id,start:routine.start,end:iso(epoch(routine.start)+t.minutes*60000),locked:true,state:'planned'});
  }
  free=coalesce(free);
  const urgentUsed=workUsage(profile,result.blocks.filter(b=>{const task=byTask.get(b.taskId);return Boolean(task?.urgent)&&(task?.category||'work')==='work';}),week);
  const countUrgent=(b:Block)=>{
    for(const [date,used] of workUsage(profile,[b],week))urgentUsed.set(date,(urgentUsed.get(date)||0)+used);
  };
  const completion=new Map<string,number>(),waiting=new Map<string,Task>();
  for(const t of tasks){
    if(closed(t)){completion.set(t.id,t.readyAt?epoch(t.readyAt):t.passiveAfter?epoch(t.completedAt||now)+t.passiveAfter.minutes*60000:clock);continue;}
    if(t.blockedReason){result.unplaced.push({taskId:t.id,minutes:t.remaining,reason:t.blockedReason});continue;}
    if(!Number.isSafeInteger(t.minutes)||t.minutes<=0||!Number.isSafeInteger(t.remaining)||t.remaining<0||!Number.isSafeInteger(t.minBlock)||t.minBlock<1){result.unplaced.push({taskId:t.id,minutes:Math.max(0,t.remaining||0),reason:'estimate'});continue;}
    if(uncertain.has(t.id)||t.state==='needs-review'){result.unplaced.push({taskId:t.id,minutes:t.remaining,reason:'needs-review'});continue;}
    waiting.set(t.id,t);
  }
  while(waiting.size){
    const ready=[...waiting.values()].filter(t=>t.dependsOn.every(id=>completion.has(id))).sort(compare);
    if(!ready.length){for(const t of waiting.values())result.unplaced.push({taskId:t.id,minutes:t.remaining,reason:'dependency'});break;}
    const t=ready[0];waiting.delete(t.id);
    const held=result.blocks.filter(b=>b.taskId===t.id&&b.state!=='done'&&epoch(b.end)>clock);
    const heldMinutes=held.reduce((n,b)=>n+(epoch(b.end)-Math.max(clock,epoch(b.start)))/60000,0);
    // A short official attempt reserves its whole clock interval; elapsed time is not additional unscheduled effort.
    let remaining=t.category==='attempt'&&!t.splittable&&held.some(b=>b.locked)?0:Math.max(0,t.remaining-heldMinutes);
    const earliest=Math.max(clock,t.notBefore?epoch(t.notBefore):-Infinity,...t.dependsOn.map(id=>completion.get(id)!));
    const before=t.beforeRoutine?result.protected.find(p=>p.id===t.beforeRoutine):null;
    const deadline=Math.min(t.deadline?epoch(t.deadline):end,end,before?epoch(before.start):Infinity,t.readyWithinMinutes&&t.dependsOn.length?Math.max(...t.dependsOn.map(id=>completion.get(id)!))+t.readyWithinMinutes*60000:Infinity)-(t.passiveAfter?.minutes||0)*60000;
    if(t.routineRef){const block=held[0];if(block&&epoch(block.start)>=earliest)completion.set(t.id,epoch(block.end)+(t.passiveAfter?.minutes||0)*60000);else result.unplaced.push({taskId:t.id,minutes:t.remaining,reason:'dependency'});continue;}
    let options=(t.urgent?free:reserveWindows(free,profile,urgentUsed)).filter(w=>(t.category||'work')==='work'?w.kind==='work'||Boolean(t.urgent)&&w.kind==='reserve':w.kind==='personal');
    options=options.flatMap(w=>{const value=clip(w,Math.ceil(earliest/60000)*60000,deadline);return value?[{...value,kind:w.kind}]:[];});
    if(t.desiredWindow){
      const desired=t.desiredWindow;
      options=options.flatMap(w=>{
        const date=dateAt(w.start,zone);if(desired.date&&desired.date!==date)return [];
        const bounds=interval(date,desired.start,desired.end,zone),value=clip(w,epoch(bounds.start),epoch(bounds.end));return value?[{...value,kind:w.kind}]:[];
      });
    }
    let index=0;
    for(const option of options){
      if(remaining<=0)break;const capacity=duration(option);let take=Math.min(remaining,capacity);
      if(!t.splittable){if(capacity<remaining)continue;take=remaining;}
      else{
        if(remaining>capacity&&remaining-capacity<t.minBlock)take=remaining-t.minBlock;
        if(take<t.minBlock)continue;
      }
      let optionStart=epoch(option.start);
      if(t.passiveAfter){
        const occupied=[...result.blocks.flatMap(b=>{const owner=byTask.get(b.taskId);return owner?.passiveAfter?.resource===t.passiveAfter!.resource?closed(owner)&&owner.completedAt?[{start:epoch(owner.completedAt),end:owner.readyAt?epoch(owner.readyAt):epoch(owner.completedAt)+owner.passiveAfter.minutes*60000}]:[{start:epoch(b.start),end:epoch(b.end)+owner.passiveAfter.minutes*60000}]:[];}),...tasks.flatMap(owner=>closed(owner)&&owner.completedAt&&owner.passiveAfter?.resource===t.passiveAfter!.resource?[{start:epoch(owner.completedAt),end:owner.readyAt?epoch(owner.readyAt):epoch(owner.completedAt)+owner.passiveAfter.minutes*60000}]:[])].sort((a,b)=>a.start-b.start);
        for(const busy of occupied)if(optionStart<busy.end&&busy.start<optionStart+(take+t.passiveAfter.minutes)*60000)optionStart=busy.end;
        if(optionStart+take*60000>epoch(option.end))continue;
      }
      const b:Block={id:`plan:${t.id}:${option.start}:${index++}`,taskId:t.id,start:iso(optionStart),end:iso(optionStart+take*60000),locked:false,state:'planned'};
      result.blocks.push(b);remaining-=take;if(t.urgent&&(t.category||'work')==='work')countUrgent(b);
      free=free.flatMap(w=>subtract([w],[b]).map(value=>({...value,kind:w.kind})));
    }
    if(remaining>0)result.unplaced.push({taskId:t.id,minutes:remaining,reason:t.desiredWindow?'desired-window':t.deadline?'deadline':!t.splittable?'contiguous':'no-time'});
    else completion.set(t.id,Math.max(earliest,...result.blocks.filter(b=>b.taskId===t.id&&b.state!=='done').map(b=>epoch(b.end)+(t.passiveAfter?.minutes||0)*60000)));
  }
  const blockedRoutines=new Set(result.unplaced.filter(u=>u.reason==='dependency').map(u=>u.taskId));result.blocks=result.blocks.filter(b=>!byTask.get(b.taskId)?.routineRef||!blockedRoutines.has(b.taskId));
  result.conflicts.push(...diagnoseTasks(profile,tasks,result.blocks,clock));
  result.blocks.sort((a,b)=>epoch(a.start)-epoch(b.start)||byId(a,b));
  result.windows=reserveWindows(free,profile,urgentUsed);result.unplaced.sort((a,b)=>a.taskId<b.taskId?-1:a.taskId>b.taskId?1:0);
  return result;
}
