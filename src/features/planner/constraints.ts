import type {Block,PlanConflict,Profile,Task} from '../../domain/contracts';
import {dateAt,epoch,subtract} from './time';
import {workWindows} from './windows';

export const isClosed=(task:Task)=>task.state==='done'||task.state==='submitted';
export function heldMinutes(taskId:string,blocks:Block[],clock:number){
  return blocks.filter(b=>b.taskId===taskId&&b.state!=='done'&&epoch(b.end)>clock).reduce((n,b)=>n+(epoch(b.end)-Math.max(clock,epoch(b.start)))/60000,0);
}
export function completionOf(task:Task|undefined,blocks:Block[],clock:number):number{
  if(!task)return Infinity;if(isClosed(task))return task.readyAt?epoch(task.readyAt):task.passiveAfter?epoch(task.completedAt||new Date(clock).toISOString())+task.passiveAfter.minutes*60000:-Infinity;
  if(task.state==='needs-review'||blocks.some(b=>b.taskId===task.id&&b.state==='needs-review'))return Infinity;
  if(heldMinutes(task.id,blocks,clock)<task.remaining)return Infinity;
  return Math.max(clock,...blocks.filter(b=>b.taskId===task.id&&b.state!=='done'&&epoch(b.end)>clock).map(b=>epoch(b.end)+(task.passiveAfter?.minutes||0)*60000));
}
export function diagnoseTasks(profile:Profile,tasks:Task[],blocks:Block[],clock:number):PlanConflict[]{
  const byTask=new Map(tasks.map(t=>[t.id,t])),conflicts:PlanConflict[]=[];
  for(const task of tasks){
    if(!(task.category==='attempt'&&!task.splittable)&&heldMinutes(task.id,blocks,clock)>task.remaining){const held=blocks.filter(b=>b.taskId===task.id&&b.state!=='done'&&epoch(b.end)>clock);conflicts.push({date:dateAt(held[0].start,profile.timezone),reason:'fixed-exceeds-remaining',ids:held.map(b=>b.id)});}
  }
  for(const block of blocks){
    const task=byTask.get(block.taskId);if(!task)continue;const date=dateAt(block.start,profile.timezone);
    if((task.category||'work')==='work'&&subtract([block],workWindows(profile,date)).length)conflicts.push({date,reason:'outside-work',ids:[block.id]});
    if(task.notBefore&&epoch(block.start)<epoch(task.notBefore))conflicts.push({date,reason:'not-before',ids:[block.id]});
    if(task.deadline&&epoch(block.end)>epoch(task.deadline))conflicts.push({date,reason:'deadline',ids:[block.id]});
    if(isClosed(task)||block.state==='done')continue;
    for(const id of task.dependsOn)if(epoch(block.start)<completionOf(byTask.get(id),blocks,clock))conflicts.push({date,reason:'dependency',ids:[block.id,id]});
  }
  return conflicts;
}
