import type {Entity,Profile,Json} from '../../domain/contracts';
import {object,preparePlan,readPlan,retireUnstarted,compactPlan} from '../planner/persistence';
import {weekOf} from '../planner/time';
export const merge=(a:Entity[],b:Entity[])=>[...new Map([...a,...b].map(e=>[e.id,e])).values()];
export const row=(id:string,kind:string,data:unknown,revision=0):Entity=>({id,kind,revision,deleted:false,data:JSON.parse(JSON.stringify(data)) as Json});
export function planChanges(entities:Entity[],changes:Entity[],profile:Profile,now:string,dates:string[]){
 changes.push(...retireUnstarted(entities,changes,now));let all=merge(entities,changes);const current=weekOf(now,profile.timezone),visible=[readPlan(entities)?.weekStart||current,current].sort().at(-1)!,weeks=[...new Set(dates.map(d=>weekOf(d+'T12:00:00Z',profile.timezone)))].filter(w=>w!==visible);weeks.push(visible);
 const original=readPlan(entities);
 for(const week of weeks){const calculated=preparePlan(all,profile,now,week,'guided-learning',{activity:week===visible});all=merge(all,calculated);changes.push(...calculated.filter(e=>e.kind!=='plan'&&e.kind!=='plan-history'));const history=calculated.find(e=>e.kind==='plan-history')!;changes.push({...history,data:{...object(history.data),previous:week===visible?compactPlan(original,entities) as unknown as Json:null,...(week===visible?{affectedWeeks:weeks,previousBlocks:(original?.result.blocks||[]).filter(b=>weeks.includes(weekOf(b.start,profile.timezone)))}:{})}});if(week===visible)changes.push(calculated.find(e=>e.kind==='plan')!);}
 return merge([],changes);
}
