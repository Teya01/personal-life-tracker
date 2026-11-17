import type {Block,PlanConflict,Profile,ProtectedTime,SourceEvent,Window} from '../../domain/contracts';
import {addDays,clip,dateAt,duration,epoch,interval,iso,localToInstant,overlaps,subtract,weekday,type Interval} from './time';
export type {Window};
export type DayAvailability={windows:Window[];protected:ProtectedTime[];conflicts:PlanConflict[]};

export function sourceInterval(event:SourceEvent){return interval(event.date,event.starts,event.ends,event.timezone);}
export function workWindows(profile:Profile,date:string):Interval[]{
  if(!profile.work.days.includes(weekday(date)))return [];
  const zone=profile.timezone;
  return subtract([interval(date,profile.work.window.start,profile.work.window.end,zone)],[interval(date,profile.work.lunch.start,profile.work.lunch.end,zone),interval(date,profile.meals.dinner.start,profile.meals.dinner.end,zone)]);
}
export function workUsage(profile:Profile,blocks:Block[],week:string):Map<string,number>{
  const result=new Map<string,number>();
  for(let day=0;day<7;day++){
    const date=addDays(week,day);let minutes=0;
    for(const block of blocks)for(const window of workWindows(profile,date)){
      const value=clip(block,epoch(window.start),epoch(window.end));if(value)minutes+=duration(value);
    }
    if(minutes)result.set(date,minutes);
  }
  return result;
}
export function blockingEvents(profile:Profile,events:SourceEvent[]){
  return events.filter(e=>e.selected===true||e.group===null||e.group===profile.study.group).filter(e=>{
    if(e.kind!=='lecture')return true;
    const start=sourceInterval(e).start;
    const moscow=new Intl.DateTimeFormat('en-GB',{timeZone:profile.studyTimezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(start));
    return !profile.study.replayStartsMsk.includes(moscow)&&moscow<profile.study.replayFromMsk;
  });
}
export function reserveWindows(free:Window[],profile:Profile,used:Map<string,number>=new Map()):Window[]{
  const work=free.filter(w=>w.kind!=='personal').map(w=>({...w,kind:'work' as const})),result:Window[]=free.filter(w=>w.kind==='personal');
  const dates=[...new Set(work.map(w=>dateAt(w.start,profile.timezone)))].sort();
  for(const date of dates){
    let reserve=Math.max(0,profile.reserveMinutes-(used.get(date)||0));
    const day=work.filter(w=>dateAt(w.start,profile.timezone)===date);
    for(const w of [...day].reverse()){
      const take=Math.min(reserve,duration(w));reserve-=take;
      if(take<duration(w))result.push({...w,end:iso(epoch(w.end)-take*60000),kind:'work'});
      if(take>0)result.push({start:iso(epoch(w.end)-take*60000),end:w.end,kind:'reserve'});
    }
  }
  return result.sort((a,b)=>epoch(a.start)-epoch(b.start)||a.kind.localeCompare(b.kind));
}
export function buildDay(profile:Profile,date:string,events:SourceEvent[]=[],locked:readonly Block[]=[],options:{notBefore?:string;preserved?:ProtectedTime[];routines?:ProtectedTime[]}={}):DayAvailability{
  const zone=profile.timezone,start=epoch(localToInstant(date,'00:00',zone)),end=epoch(localToInstant(addDays(date,1),'00:00',zone));
  const selected=blockingEvents(profile,events),source=selected.map(e=>({event:e,...sourceInterval(e)}));
  const late=source.some(e=>e.event.kind==='seminar'&&dateAt(e.end,zone)===date&&epoch(e.end)===epoch(localToInstant(date,profile.sleep.lateSeminarEnd,zone)));
  const protectedTimes:ProtectedTime[]=[],conflicts:PlanConflict[]=[];
  const clock=options.notBefore?epoch(options.notBefore):start;
  const add=(kind:string,label:string,times:{start:string;end:string})=>{const value=interval(date,times.start,times.end,zone);protectedTimes.push({id:`${kind}:${date}`,date,kind,label,...value});};
  add('sleep','Сон',late?profile.sleep.afterLateSeminar:profile.sleep.normal);
  if(late)add('wind-down','Подготовка ко сну',{start:profile.sleep.lateSeminarEnd,end:profile.sleep.afterLateSeminar.start});
  add('breakfast','Завтрак',late?profile.meals.breakfastAfterLateSeminar:profile.meals.breakfast);
  const activity=options.routines?.find(r=>r.id==='activity:'+date),shower=options.routines?.find(r=>r.id==='shower:'+date);if(activity)protectedTimes.push({...activity});else add('activity','Движение',profile.activity.window);if(shower)protectedTimes.push({...shower});else add('shower','Душ',profile.activity.shower);add('dinner','Ужин',profile.meals.dinner);
  for(const r of options.routines||[])if(r.date===date&&!protectedTimes.some(p=>p.id===r.id))protectedTimes.push({...r});
  const workday=profile.work.days.includes(weekday(date));
  const frame=interval(date,profile.work.window.start,profile.work.window.end,zone);
  if(workday)add('lunch','Обед',profile.work.lunch);
  for(const row of source){const value=clip(row,start,end);if(value)protectedTimes.push({id:'source:'+row.event.sourceId+':'+date,date,kind:'source',label:row.event.subject,...value});}
  const family=interval(date,profile.family.window.start,profile.family.window.end,zone);
  const moveFamily=source.some(s=>s.event.kind==='seminar'&&overlaps(s,family));
  const movable=(kind:string,label:string,minutes:number)=>{
    const previous=options.preserved?.find(p=>p.date===date&&p.kind===kind&&epoch(p.start)<=clock);
    if(previous){protectedTimes.push({...previous});return;}
    const awakeStart=epoch(localToInstant(date,late?profile.sleep.afterLateSeminar.end:profile.sleep.normal.end,zone));
    const first=Math.max(awakeStart,Math.ceil(clock/60000)*60000);
    const candidates=first<end?subtract([{start:iso(first),end:iso(end)}],[...protectedTimes,...locked,...(workday?[frame]:[])]):[];
    const slot=candidates.find(w=>duration(w)>=minutes);
    if(slot)protectedTimes.push({id:kind+':'+date,date,kind,label,start:slot.start,end:iso(epoch(slot.start)+minutes*60000)});
    else conflicts.push({date,reason:kind==='family'?'family-unavailable':kind==='weekly-review'?'review-unavailable':'rest-unavailable',ids:[kind+':'+date]});
  };
  if(!moveFamily)add('family','Семья',profile.family.window);
  else movable('family','Семья · перенос из-за семинара',profile.family.minutes);
  if(weekday(date)===6)movable('rest','Свободное время',profile.household.saturdayFreeMinutes);
  if(weekday(date)===7)movable('weekly-review','Обзор недели',profile.household.weeklyReviewMinutes);
  for(let i=0;i<protectedTimes.length;i++)for(let j=i+1;j<protectedTimes.length;j++)if(overlaps(protectedTimes[i],protectedTimes[j]))conflicts.push({date,reason:'overlap',ids:[protectedTimes[i].id,protectedTimes[j].id]});
  const busy=[...protectedTimes,...locked];
  const work:Window[]=workday?subtract([frame],busy).map(w=>({...w,kind:'work'})):[];
  const personal:Window[]=subtract([{start:iso(start),end:iso(end)}],[...busy,...(workday?[frame]:[])]).map(w=>({...w,kind:'personal'}));
  return {windows:reserveWindows([...work,...personal],profile),protected:protectedTimes,conflicts};
}
export const buildWindows=(profile:Profile,date:string,events:SourceEvent[])=>buildDay(profile,date,events).windows;
