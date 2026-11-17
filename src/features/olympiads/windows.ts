import type {Direction} from './catalog';
import {epoch,iso} from '../planner/time';
export type Span={start:string;end:string};
export function attemptEnd(start:string,durationMinutes:number,hardStop:string|null):string{
 if(!Number.isSafeInteger(durationMinutes)||durationMinutes<1||durationMinutes>10080)throw Error('attempt_duration');
 const end=Math.min(epoch(start)+durationMinutes*60000,hardStop?epoch(hardStop):Infinity);if(end<=epoch(start))throw Error('attempt_expired');return iso(end);
}
export function lastFullStart(course:Direction):string|null{
 for(const w of [...course.windows].sort((a,b)=>epoch(b.end)-epoch(a.end))){const end=Math.min(epoch(w.end),course.hardStop?epoch(course.hardStop)-course.durationMinutes*60000:Infinity);if(end>=epoch(w.start))return iso(end);}return null;
}
export const isAllowedStart=(course:Direction,start:string)=>course.windows.some(w=>epoch(start)>=epoch(w.start)&&epoch(start)<=epoch(w.end));
export function findAttemptSlots(course:Direction,free:Span[],now:string,limit=3):Span[]{
 const slots:Span[]=[];
 for(const w of course.windows)for(const f of free){
  const start=Math.ceil(Math.max(epoch(now)+1,epoch(w.start),epoch(f.start))/60000)*60000;if(start>epoch(w.end)||start>=epoch(f.end))continue;
  if(course.hardStop&&start>=epoch(course.hardStop))continue;
  const end=attemptEnd(iso(start),course.durationMinutes,course.hardStop);
  if(!course.finishAfterWindow&&epoch(end)>epoch(w.end))continue;
  if((course.multiDay?Math.min(epoch(end),start+15*60000):epoch(end))>epoch(f.end))continue;
  if(!slots.some(s=>s.start===iso(start)))slots.push({start:iso(start),end});
 }
 return slots.sort((a,b)=>epoch(a.start)-epoch(b.start)).slice(0,limit);
}
