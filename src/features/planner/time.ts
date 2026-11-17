import {Temporal} from '@js-temporal/polyfill';
import type {Window} from '../../domain/contracts';

export type Interval={start:string;end:string};
export const epoch=(instant:string)=>Temporal.Instant.from(instant).epochMilliseconds;
export const iso=(milliseconds:number)=>Temporal.Instant.fromEpochMilliseconds(milliseconds).toString({fractionalSecondDigits:3});
export const dateAt=(instant:string,timezone:string)=>Temporal.Instant.from(instant).toZonedDateTimeISO(timezone).toPlainDate().toString();
export const addDays=(date:string,days:number)=>Temporal.PlainDate.from(date).add({days}).toString();
export const weekday=(date:string)=>Temporal.PlainDate.from(date).dayOfWeek;
export const weekOf=(instant:string,timezone:string)=>{const date=dateAt(instant,timezone);return addDays(date,1-weekday(date));};
export function localToInstant(date:string,time:string,timezone:string){
  return Temporal.PlainDate.from(date).toPlainDateTime(Temporal.PlainTime.from(time)).toZonedDateTime(timezone,{disambiguation:'reject'}).toInstant().toString();
}
export function interval(date:string,start:string,end:string,timezone:string):Interval{
  const first=localToInstant(date,start,timezone),last=localToInstant(end<=start?addDays(date,1):date,end,timezone);
  return {start:iso(epoch(first)),end:iso(epoch(last))};
}
export const duration=(value:Interval)=>(epoch(value.end)-epoch(value.start))/60000;
export const overlaps=(a:Interval,b:Interval)=>epoch(a.start)<epoch(b.end)&&epoch(b.start)<epoch(a.end);
export function subtract(free:Interval[],busy:readonly Interval[]):Interval[]{
  let result=free.map(v=>({...v}));
  for(const cut of busy){
    result=result.flatMap(value=>{
      if(!overlaps(value,cut))return [value];const parts:Interval[]=[];
      if(epoch(value.start)<epoch(cut.start))parts.push({start:value.start,end:iso(epoch(cut.start))});
      if(epoch(cut.end)<epoch(value.end))parts.push({start:iso(epoch(cut.end)),end:value.end});return parts;
    });
  }
  return result.sort((a,b)=>epoch(a.start)-epoch(b.start));
}
export function clip(value:Interval,start:number,end:number):Interval|null{
  const first=Math.max(epoch(value.start),start),last=Math.min(epoch(value.end),end);
  return first<last?{start:iso(first),end:iso(last)}:null;
}
export function coalesce(windows:Window[]):Window[]{
  const result:Window[]=[];
  for(const window of [...windows].sort((a,b)=>epoch(a.start)-epoch(b.start))){
    const last=result.at(-1);
    if(last&&last.kind===window.kind&&epoch(window.start)<=epoch(last.end))last.end=iso(Math.max(epoch(last.end),epoch(window.end)));
    else result.push({...window});
  }
  return result;
}
