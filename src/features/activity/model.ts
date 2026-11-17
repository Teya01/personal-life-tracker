import raw from '../../../content/workouts/catalog.json' with {type:'json'};
import type {Entity,Profile} from '../../domain/contracts';
import {object,preparePlan,prepareProgress} from '../planner/persistence';
import {addDays,dateAt,localToInstant,weekOf} from '../planner/time';
const merge=(a:Entity[],b:Entity[])=>[...new Map([...a,...b].map(e=>[e.id,e])).values()];
const row=(id:string,kind:string,data:unknown):Entity=>({id,kind,data:JSON.parse(JSON.stringify(data)),revision:0,deleted:false});
import {replaceFact} from '../learning/facts';
import {planChanges} from '../learning/plans';
import {readPlan} from '../planner/persistence';
import {buildDay,workWindows} from '../planner/windows';
import {epoch,iso,overlaps} from '../planner/time';
export const workouts=raw.workouts;
export const activityNotes=raw.notes;
export const isWorkoutUnavailable=(entities:Entity[],id:string)=>Boolean(object(entities.find(e=>e.id==='workout-status:'+id&&!e.deleted)?.data||{}).unavailable);
export function activityTasks(entities:Entity[],profile:Profile,week:string){
 return Array.from({length:7},(_,i)=>addDays(week,i)).flatMap((date,i)=>{const id='activity:'+date;if(entities.some(e=>e.id===id))return [];const w=workouts[i%2];return [row(id,'task',{id,title:'Движение · '+w.name,minutes:30,remaining:30,minBlock:30,splittable:false,priority:3,dependsOn:[],state:'todo',category:'activity',workflow:'activity',balanceAreaId:'health',routineRef:id,notBefore:localToInstant(date,profile.activity.window.start,profile.timezone),deadline:localToInstant(date,profile.activity.window.end,profile.timezone),date,workoutId:w.id,intensity:'moderate',videoUnavailable:isWorkoutUnavailable(entities,w.id)})];});
}
export function changeActivity(entities:Entity[],id:string,workoutId:string,intensity:string,videoUnavailable:boolean){
 const t=entities.find(e=>e.id===id&&!e.deleted&&object(e.data).workflow==='activity'),w=workouts.find(w=>w.id===workoutId);if(!t||!w||!['gentle','moderate'].includes(intensity)||object(t.data).state==='done')throw Error('activity_invalid');return [{...t,data:{...object(t.data),title:'Движение · '+w.name,workoutId,intensity,videoUnavailable}},{...row('workout-status:'+workoutId,'workout-status',{workoutId,unavailable:videoUnavailable,checkedAt:new Date().toISOString()}),revision:entities.find(e=>e.id==='workout-status:'+workoutId)?.revision||0}];
}
export function activityResult(entities:Entity[],profile:Profile,date:string,status:'done'|'skipped',minutes:number,wellbeing:string,now:string){
 const id='activity:'+date,t=entities.find(e=>e.id===id&&!e.deleted);if(!t||date>dateAt(now,profile.timezone)||!['done','skipped'].includes(status)||!Number.isSafeInteger(minutes)||minutes<0||minutes>30||status==='skipped'&&minutes!==0||wellbeing.length>1000)throw Error('activity_invalid');if(object(t.data).state==='done')throw Error('activity_closed');
 const changes=[...prepareProgress(entities,id,minutes,0,now,'activity'),row('activity-log:'+date,'activity-log',{date,status,actualMinutes:minutes,wellbeing:wellbeing.trim(),workoutId:object(t.data).workoutId,intensity:object(t.data).intensity,at:now})];for(const e of changes)if(e.kind==='progress')e.data={...object(e.data),occurredOn:date};const all=merge(entities,changes);return merge(changes,preparePlan(all,profile,now,weekOf(date+'T12:00:00Z',profile.timezone),'activity-result'));
}

export function reopenActivity(entities:Entity[],profile:Profile,date:string,now:string){
 const log=entities.find(e=>e.id==='activity-log:'+date&&!e.deleted),changes=replaceFact(entities,'activity:'+date,null,now,now);if(log)changes.push({...log,deleted:true});return planChanges(entities,changes,profile,now,[date]);
}
export function correctActivity(entities:Entity[],profile:Profile,date:string,minutes:number,wellbeing:string,now:string){
 const log=entities.find(e=>e.id==='activity-log:'+date&&!e.deleted);if(!log||wellbeing.length>1000||object(log.data).status==='skipped'&&minutes!==0)throw Error('activity_invalid');return planChanges(entities,[...replaceFact(entities,'activity:'+date,minutes,now,now,date),{...log,data:{...object(log.data),actualMinutes:minutes,wellbeing,at:now}}],profile,now,[date]);
}
export function moveActivity(entities:Entity[],profile:Profile,date:string,start:string,now:string){
 const id='activity:'+date,t=entities.find(e=>e.id===id&&!e.deleted),begin=localToInstant(date,start,profile.timezone),end=iso(epoch(begin)+30*60000),showerEnd=iso(epoch(begin)+50*60000);if(!t||object(t.data).state==='done'||epoch(begin)<=epoch(now)||dateAt(showerEnd,profile.timezone)!==date||workWindows(profile,date).some(w=>overlaps({start:begin,end:showerEnd},w)))throw Error('activity_time');
 const changes=[{...t,data:{...object(t.data),notBefore:begin,deadline:end}},row('activity-window:'+date,'routine-reservation',{id,date,kind:'activity',label:'Движение · выбранное время',start:begin,end}),row('shower-window:'+date,'routine-reservation',{id:'shower:'+date,date,kind:'shower',label:'Душ · после движения',start:end,end:showerEnd})];
 const proposed=planChanges(entities,changes,profile,now,[date]),plan=readPlan(proposed);if(!plan||plan.result.conflicts.some(c=>c.ids.includes(id)||c.ids.includes('shower:'+date)))throw Error('activity_conflict');return proposed;
}
