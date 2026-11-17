import {Temporal} from '@js-temporal/polyfill';
import type {Entity,Mutation,Profile} from '../../domain/contracts';
import type {StoredPlan} from '../planner/persistence';
import {object,readWeekPlan} from '../planner/persistence';
import {addDays,clip,duration,epoch,localToInstant} from '../planner/time';
export type Area={id:string;name:string;desired:string};
export type CalendarEntry={id:string;start:string;end:string;areaIds?:string[]};
const ids=['career','finance','health','family','friends','growth','rest','home'];
export function readAreas(entities:Entity[],profile:Profile):Area[]{
 const config=entities.find(e=>e.id==='balance-settings'&&!e.deleted);
 return config?(object(config.data).areas as unknown as Area[]):profile.balanceAreas.map((name,i)=>({id:ids[i]||'area-'+i,name,desired:''}));
}
export function settingsChange(entities:Entity[],areas:Area[],priorities:string[]):Entity{
 if(!areas.length||areas.length>12||new Set(areas.map(a=>a.id)).size!==areas.length||areas.some(a=>!a.name.trim()||a.name.length>80||a.desired.length>500)||priorities.length>3||priorities.some(id=>!areas.some(a=>a.id===id)))throw Error('invalid_balance_settings');
 return {id:'balance-settings',kind:'balance-settings',revision:entities.find(e=>e.id==='balance-settings')?.revision||0,deleted:false,data:{areas:areas.map(a=>({...a,name:a.name.trim()})),priorities:[...new Set(priorities)]}};
}
export function updateBalance(areaId:string,score:number,date:string,entities:Entity[]=[]):Mutation{
 if(!areaId||!Number.isInteger(score)||score<1||score>10||Temporal.PlainDate.from(date,{overflow:'reject'}).toString()!==date)throw Error('invalid_rating');
 const previous=ratingHistory(entities,areaId).map(r=>Date.parse(r.recordedAt)).filter(Number.isFinite);
 const recordedAt=new Date(Math.max(Date.now(),...previous.map(t=>t+1))).toISOString();
 return {opId:crypto.randomUUID(),baseRevision:0,changes:[{id:'balance-rating:'+crypto.randomUUID(),kind:'balance-rating',revision:0,deleted:false,data:{areaId,score,date,recordedAt}}]};
}
export function ratingHistory(entities:Entity[],areaId:string){
 return entities.filter(e=>e.kind==='balance-rating'&&!e.deleted&&object(e.data).areaId===areaId).map(e=>{const d=object(e.data);return {date:String(d.date),score:Number(d.score),recordedAt:String(d.recordedAt),revision:e.revision};}).sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.recordedAt).localeCompare(String(a.recordedAt))||b.revision-a.revision);
}
const taskArea=(data:ReturnType<typeof object>)=>String(data.balanceAreaId||((data.category||'work')==='work'?'career':'growth'));
const routineArea:Record<string,string>={sleep:'health','wind-down':'health',breakfast:'health',lunch:'health',dinner:'health',activity:'health',shower:'health',family:'family',rest:'rest','weekly-review':'growth',source:'growth'};
export function calendarEntries(entities:Entity[],plan:StoredPlan|null):CalendarEntry[]{
 if(!plan)return [];
 const labels=new Map(entities.filter(e=>e.kind==='time-labels'&&!e.deleted).map(e=>[String(object(e.data).targetId),object(e.data).labels as string[]]));
 return [...plan.result.protected.map(p=>({...p,areaIds:[routineArea[p.kind]||'home',...(labels.get(p.id)||[])]})),...plan.result.blocks.map(b=>{const task=entities.find(e=>e.id===b.taskId);return {...b,areaIds:[task?taskArea(object(task.data)):'']};})];
}
export function occupiedMinutes(entries:{start:string;end:string}[]):number{
 let total=0,last=-Infinity;
 for(const e of [...entries].sort((a,b)=>epoch(a.start)-epoch(b.start))){const start=epoch(e.start),end=epoch(e.end);total+=Math.max(0,end-Math.max(start,last));last=Math.max(last,end);}
 return Math.round(total/60000);
}
export function balanceReport(entities:Entity[],profile:Profile,plan:StoredPlan|null,week:string){
 plan=readWeekPlan(entities,week,plan);
 const start=epoch(localToInstant(week,'00:00',profile.timezone)),end=epoch(localToInstant(addDays(week,7),'00:00',profile.timezone));
 const inWeek=(value:{start:string;end:string})=>clip(value,start,end),tasks=entities.filter(e=>e.kind==='task'),byTask=new Map(tasks.map(t=>[t.id,object(t.data)]));
 const blocks=plan?.result.blocks.flatMap(b=>{const clipped=inWeek(b);return clipped?[{...b,...clipped}]:[];})||[];
 const all=calendarEntries(entities,plan).flatMap(e=>{const clipped=inWeek(e);return clipped?[{...e,...clipped}]:[];});
 const progress=entities.filter(e=>e.kind==='progress'&&!e.deleted).map(e=>object(e.data)).filter(d=>{const at=typeof d.occurredOn==='string'?localToInstant(d.occurredOn,'12:00',profile.timezone):d.at;return typeof at==='string'&&epoch(at)>=start&&epoch(at)<end;});
 return {available:Boolean(plan),occupied:occupiedMinutes(all),planned:occupiedMinutes(blocks),areas:readAreas(entities,profile).map(area=>{
  const history=ratingHistory(entities,area.id),goals=entities.filter(e=>e.kind==='goal'&&!e.deleted&&object(e.data).areaId===area.id);
  return {...area,score:history.length?Number(history[0].score):null,scoreDate:history.length?String(history[0].date):null,previousScore:history.length>1?Number(history[1].score):null,
   planned:occupiedMinutes(blocks.filter(b=>taskArea(byTask.get(b.taskId)||{})===area.id)),actual:progress.filter(p=>taskArea(byTask.get(String(p.taskId))||{})===area.id).reduce((n,p)=>n+Number(p.actualMinutes||0),0),
   related:occupiedMinutes(all.filter(e=>e.areaIds?.includes(area.id))),goals:goals.length,completedGoals:goals.filter(e=>object(e.data).state==='done').length};
 })};
}
