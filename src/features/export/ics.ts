import type {Entity} from '../../domain/contracts';
import {object,readPlan,readWeekPlan,type StoredPlan} from '../planner/persistence';
import {sha256} from './json';
const escape=(s:string)=>s.replaceAll('\\','\\\\').replaceAll('\r\n','\n').replaceAll('\r','\n').replaceAll('\n','\\n').replaceAll(';','\\;').replaceAll(',','\\,');
const stamp=(s:string)=>{const d=new Date(s);if(!Number.isFinite(d.getTime()))throw Error('invalid_calendar_date');return d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');};
// Planner IDs embed their original start. Keep the task/split identity across recalculation.
const eventIdentity=(id:string)=>id.replace(/^plan:(.*):\d{4}-\d{2}-\d{2}T.*:(\d+)$/,'plan:$1:$2').replace(/^(attempt-block:.*):\d{4}-\d{2}-\d{2}T.*$/,'$1');
export function foldLine(line:string){let part='',bytes=0;const out:string[]=[];for(const c of line){const n=new TextEncoder().encode(c).length;if(bytes+n>75){out.push(part);part=' ';bytes=1;}part+=c;bytes+=n;}return [...out,part].join('\r\n');}
export async function exportIcs(entities:Entity[],ownerId:string):Promise<string>{
 const weeks=new Set<string>(),active=readPlan(entities);if(active)weeks.add(active.weekStart);
 for(const e of entities.filter(e=>!e.deleted&&e.kind==='plan-history')){const d=e.data as unknown as {previous?:StoredPlan;next?:StoredPlan};if(d.previous?.weekStart)weeks.add(d.previous.weekStart);if(d.next?.weekStart)weeks.add(d.next.weekStart);}
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Moy Ritm//Personal Tracker//RU','CALSCALE:GREGORIAN','X-WR-CALNAME:Мой ритм'];
 const seen=new Map<string,number>(),tasks=new Map(entities.filter(e=>!e.deleted&&e.kind==='task').map(e=>[e.id,object(e.data)]));
 for(const week of [...weeks].sort()){
  const plan=readWeekPlan(entities,week,active);if(!plan)continue;
  const events=[...plan.result.protected.map(b=>({...b,title:b.label,key:'routine:'+b.id})),...plan.result.blocks.filter(b=>{const t=tasks.get(b.taskId);return !t?.routineRef||!plan.result.protected.some(p=>p.id===t.routineRef);}).map(b=>({...b,title:String(tasks.get(b.taskId)?.title||'Запланированное дело'),key:'block:'+b.id}))];
  for(const e of events.sort((a,b)=>a.key.localeCompare(b.key))){const identity=week+':'+(e.key.startsWith('block:')?'block:'+eventIdentity(e.key.slice(6)):e.key),occurrence=seen.get(identity)||0,key=identity+':'+occurrence;seen.set(identity,occurrence+1);
   lines.push('BEGIN:VEVENT','UID:'+await sha256(ownerId+':'+key)+'@moy-ritm','DTSTAMP:'+stamp(plan.createdAt),'DTSTART:'+stamp(e.start),'DTEND:'+stamp(e.end),'SUMMARY:'+escape(e.title),'SEQUENCE:'+Math.max(0,...entities.filter(x=>x.kind==='plan'||x.kind==='plan-history').map(x=>x.revision)),'END:VEVENT');
  }
 }
 return [...lines,'END:VCALENDAR'].map(foldLine).join('\r\n')+'\r\n';
}
