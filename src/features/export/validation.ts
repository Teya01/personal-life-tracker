import {Temporal} from '@js-temporal/polyfill';
import type {Entity} from '../../domain/contracts';
import {validateProfile} from '../../domain/profile';
import {validateMenu,type Menu} from '../meals/menu';
type RecordValue=Record<string,unknown>;
const fail=()=>{throw Error('invalid_application_backup');};
function record(value:unknown):RecordValue{if(!value||typeof value!=='object'||Array.isArray(value))return fail();return value as RecordValue;}
function text(value:unknown):asserts value is string{if(typeof value!=='string')fail();}
function list(value:unknown):unknown[]{if(!Array.isArray(value))return fail();return value;}
function strings(value:unknown){for(const v of list(value))text(v);}
function number(value:unknown){if(typeof value!=='number'||!Number.isFinite(value)||value<0)fail();}
function date(value:unknown){text(value);if(Temporal.PlainDate.from(value,{overflow:'reject'}).toString()!==value)fail();}
function instant(value:unknown){text(value);Temporal.Instant.from(value);}
function interval(value:unknown){const d=record(value);instant(d.start);instant(d.end);if(Temporal.Instant.compare(String(d.start),String(d.end))>=0)fail();return d;}
function protectedTime(value:unknown){const d=interval(value);for(const k of ['id','kind','label'])text(d[k]);date(d.date);}
function ingredients(value:unknown){for(const item of list(value)){const i=record(item);text(i.foodId);number(i.amount);text(i.unit);text(i.form);if(i.components!==undefined)ingredients(i.components);}}
function recipe(value:unknown){const r=record(value);for(const key of ['id','name','source','storageSource','checkedAt','adaptation'])text(r[key]);for(const key of ['slots','steps','equipment','substitutions'])strings(r[key]);for(const key of ['servings','activeMinutes','passiveMinutes','batchExtraMinutes','maxBatchMeals','fridgeHours'])number(r[key]);ingredients(r.ingredients);}
function plan(value:unknown){
 const d=record(value);if(d.version!==1)fail();date(d.weekStart);instant(d.createdAt);text(d.historyId);const result=record(d.result);
 for(const b of list(result.blocks)){const r=interval(b);text(r.id);text(r.taskId);if(typeof r.locked!=='boolean'||r.state!==undefined&&!['planned','doing','done','needs-review'].includes(String(r.state)))fail();}
 for(const p of list(result.protected))protectedTime(p);
 for(const w of list(result.windows)){const r=interval(w);if(!['work','personal','reserve'].includes(String(r.kind)))fail();}
 for(const u of list(result.unplaced)){const r=record(u);text(r.taskId);number(r.minutes);text(r.reason);}
 for(const c of list(result.conflicts)){const r=record(c);date(r.date);text(r.reason);strings(r.ids);}
}
const known=new Set(['profile','task','progress','plan','plan-history','routine-reservation','time-labels','goal','balance-rating','balance-settings','homework','homework-progress','source-event','study-settings','study-status','study-snapshot','study-update','olympiad-catalog','olympiad-session','olympiad-attempt','olympiad-progress','olympiad-source','olympiad-settings','study-chat','study-session','meal-menu','meal-stock','grocery-purchase','prepared-batch','activity-log','activity-settings','workout-status','invest-session','invest-assessment','invest-recall','invest-chat','workflow-correction']);
export function validateApplicationEntities(entities:Entity[]){
 for(const e of entities){if(e.deleted)continue;const fixed:Record<string,string>={'profile':'profile','active-plan':'plan','olympiad-catalog':'olympiad-catalog','balance-settings':'balance-settings','study-settings':'study-settings','study-status':'study-status','study-snapshot':'study-snapshot'};const expected=fixed[e.id]||(e.id.startsWith('menu:')?'meal-menu':e.id.startsWith('meal-stock:')?'meal-stock':undefined);if(expected&&e.kind!==expected)fail();if(!known.has(e.kind))continue;const d=record(e.data);
  if(e.kind==='profile')validateProfile(e.data);
  if(e.kind==='plan')plan(d);
  if(e.kind==='plan-history'){if(typeof d.reverted!=='boolean')fail();plan(d.next);if(d.previous!==null)plan(d.previous);}
  if(e.kind==='routine-reservation')protectedTime(d);
  if(e.kind==='task'){text(d.title);if(d.minutes!==undefined)number(d.minutes);if(d.remaining!==undefined)number(d.remaining);if(d.dependsOn!==undefined)strings(d.dependsOn);for(const key of ['deadline','notBefore','completedAt','readyAt'])if(d[key]!=null)instant(d[key]);if(d.passiveAfter!=null){const p=record(d.passiveAfter);text(p.resource);number(p.minutes);}if(d.desiredWindow!=null){const w=record(d.desiredWindow);text(w.start);text(w.end);if(w.date!=null)date(w.date);}}
  if(e.kind==='balance-settings'){strings(d.priorities);for(const area of list(d.areas)){const r=record(area);text(r.id);text(r.name);text(r.desired);}}
  if(e.kind==='time-labels'){text(d.targetId);strings(d.labels);}
  if(e.kind==='source-event'){date(d.date);for(const key of ['sourceId','subject','timezone','kind'])text(d[key]);for(const key of ['starts','ends']){text(d[key]);Temporal.PlainTime.from(d[key],{overflow:'reject'});}if(d.group!==null)number(d.group);}
  if(e.kind==='olympiad-catalog'){for(const key of ['checkedAt','timezone','season'])text(d[key]);for(const direction of list(d.directions)){const r=record(direction);for(const key of ['id','name','category','organizer','level','format','courseUrl'])text(r[key]);number(r.durationMinutes);for(const w of list(r.windows))interval(w);for(const key of ['communities','additional'])for(const link of list(r[key])){const l=record(link);text(l.label);text(l.url);}record(r.specification);record(r.demo);for(const t of list(r.pathway)){const p=record(t);text(p.id);text(p.title);text(p.goal);number(p.minutes);}}}
  if(e.kind==='meal-menu'){
   if(d.menu!=null){const m=record(d.menu);for(const r of list(m.recipes))recipe(r);validateMenu(d.menu as Menu);}const q=record(d.equipment);strings(q.available);for(const k of ['cycleMinutes','dryMinutes'])number(q[k]);if(q.freezerContainers!=null)number(q.freezerContainers);text(q.prepStart);
   if(d.prices!=null){const prices=record(d.prices);for(const key of ['checkedAt','mode','label','reference'])text(prices[key]);for(const price of Object.values(record(prices.entries))){const p=record(price);number(p.amount);number(p.rub);text(p.unit);}}
  }
  if(e.kind==='meal-stock')for(const i of list(d.items)){const r=record(i);text(r.foodId);number(r.amount);text(r.unit);}
  if(e.kind==='prepared-batch'){for(const key of ['batchId','week','recipeId','preparedAt'])text(d[key]);number(d.servings);strings(d.mealIds);strings(d.frozenMeals);recipe(d.recipe);}
  if(e.kind==='invest-assessment'){list(d.answers);list(d.errors);}
  if(e.kind==='workflow-correction'){record(d.previous);list(d.progress);list(d.related);}
 }
}
