import type {Entity,Json} from '../../domain/contracts';
import {object,readPlan} from '../planner/persistence';
import {epoch} from '../planner/time';
import {row} from './plans';
// A correction replaces active accounting records and archives the old values; it is never another attendance.
export function replaceFact(entities:Entity[],id:string,minutes:number|null,at:string,now:string,occurredOn?:string){
 const task=entities.find(e=>e.id===id&&e.kind==='task'&&!e.deleted),d=object(task?.data||{});if(!task||!d.workflow||d.state!=='done'||minutes!==null&&(!Number.isSafeInteger(minutes)||minutes<0||minutes>Number(d.minutes)))throw Error('fact_invalid');
 const progress=entities.filter(e=>e.kind==='progress'&&!e.deleted&&object(e.data).taskId===id),next={...d,state:minutes===null?'todo':'done',remaining:minutes===null?d.minutes:0,actualMinutes:minutes??0},changes:Entity[]=[row('correction:'+crypto.randomUUID(),'workflow-correction',{taskId:id,previous:task,progress,related:entities.filter(e=>!e.deleted&&['activity-log','invest-recall','invest-session'].includes(e.kind)&&(object(e.data).taskId===id||e.kind==='activity-log'&&'activity:'+object(e.data).date===id)),at:now}),{...task,data:next},...progress.map(e=>({...e,deleted:true}))];
 if(minutes!==null)changes.push(row('progress:'+crypto.randomUUID(),'progress',{taskId:id,actualMinutes:minutes,remaining:0,at,...(occurredOn?{occurredOn}:{})}));
 const plan=readPlan(entities);if(plan&&minutes===null)changes.push({...entities.find(e=>e.id==='active-plan')!,data:JSON.parse(JSON.stringify({...plan,result:{...plan.result,blocks:plan.result.blocks.map(b=>b.taskId===id?{...b,state:epoch(b.start)>epoch(now)?'planned':'needs-review'}:b)}})) as Json});return changes;
}
