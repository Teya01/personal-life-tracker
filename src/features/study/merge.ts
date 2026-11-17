import type {Entity,Json,Profile,SourceEvent} from '../../domain/contracts';
import {object} from '../planner/persistence';
import {replayTask} from './replay';
import {homeworkTasks} from './homework';
import type {StudyParsed,Homework} from './types';
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Json;
const entity=(id:string,kind:string,data:unknown):Entity=>({id,kind,revision:0,deleted:false,data:json(data)});
const personal=['submitted','remainingMinutes','progressPercent','teamReady','notApplicable','prerequisites','notes','rescheduledDate','recordingOverride','reviewedMinutes','ignoreMissing','ignoredSourceFingerprint'];
export const sourceFingerprint=(data:Record<string,Json>)=>JSON.stringify(['subject','date','kind','group','starts','ends','url','occurrenceCount','officialDeadline','title'].map(key=>data[key]??null));
export function mergeStudy(previous:Entity[],imported:Entity[]):Entity[]{
  const next=new Map(imported.map(e=>[e.id,e]));const result:Entity[]=[];
  for(const old of previous){
    if(!['source-event','homework'].includes(old.kind)&&!(old.kind==='task'&&object(old.data).sourceRef)){result.push(old);continue;}
    const incoming=next.get(old.id);next.delete(old.id);
    // Group exclusion is reversible; an owner's explicit deletion is not.
    if(old.deleted&&!object(old.data).excludedByGroup){result.push(old);continue;}
    if(!incoming){result.push({...old,data:json({...object(old.data),...(!object(old.data).ignoreMissing?{sourceReview:true}:{})})});continue;}
    const data={...object(old.data),...object(incoming.data)},before=object(old.data),after=object(incoming.data);
    if(before.excludedByGroup){delete data.excludedByGroup;delete data.sourceReview;}
    if(before.ignoredSourceFingerprint===sourceFingerprint(after)){result.push({...old,data:json({...before,sourceReview:false})});continue;}
    for(const key of personal)if(key in before)data[key]=before[key];
    if(before.recordingOverride)data.recordingUrl=before.recordingUrl;
    if(old.kind==='task')for(const key of ['state','remaining','actualMinutes'])if(key in before)data[key]=before[key];
    if(old.kind==='task'){
      if(!after.blockedReason)delete data.blockedReason;
      if(before.rescheduledDate&&data.desiredWindow&&typeof data.desiredWindow==='object'&&!Array.isArray(data.desiredWindow))data.desiredWindow={...data.desiredWindow,date:before.rescheduledDate};
      if(object(before.sourceRef).type==='homework'){data.minutes=before.minutes;}
      else if(before.minutes!==after.minutes){
        if((before.actualMinutes||0)===0&&before.remaining===before.minutes&&before.state==='todo')data.remaining=after.remaining;
        else if(before.reviewedMinutes!==after.minutes){data.sourceReview=true;data.blockedReason='source-review';}
      }else if(before.sourceReview&&before.reviewedMinutes!==after.minutes){data.sourceReview=true;data.blockedReason='source-review';}
      if(before.reviewedMinutes===after.minutes){delete data.sourceReview;if(data.blockedReason==='source-review')delete data.blockedReason;}
    }
    if(old.kind==='source-event'&&before.occurrenceCount!==after.occurrenceCount){result.push({...old,data:json({...before,sourceReview:true,proposed:after})});continue;}
    result.push({...incoming,revision:old.revision,data:json(data)});
  }
  return [...result,...next.values()];
}
export function deriveStudyEntities(parsed:StudyParsed,profile:Profile,now:string,groups:Record<string,number>={}):Entity[]{
  const result:Entity[]=[];
  for(const event of parsed.events){
    if(event.group!==null&&event.group!==(groups[event.subject]??profile.study.group))continue;
    result.push(entity(event.sourceId,'source-event',{...event,selected:true}));
    const task=replayTask(event,profile);if(task)result.push(entity(task.id,'task',{...task,title:`Просмотр: ${event.subject} + ${profile.study.notesMinutes} мин. конспекта`,recordingUrl:event.recordingUrl||null,lectureMinutes:task.minutes-profile.study.notesMinutes,notesMinutes:profile.study.notesMinutes}));
  }
  for(const homework of parsed.homework){
    result.push(entity(homework.sourceId,'homework',homework));
    for(const task of homeworkTasks(homework,homework.prerequisites||[],now))result.push(entity(task.id,'task',{...task,title:`${homework.subject}: ${homework.title} · ${{read:'Прочитать условие',work:'Выполнить',check:'Проверить',submit:'Подготовить и сдать',complete:'Подготовить, проверить и сдать'}[task.id.split(':').at(-1)!]||'Уточнить остаток'}`}));
  }
  return result;
}
export function reconcileStudy(previous:Entity[],parsed:StudyParsed,profile:Profile,now:string,groups:Record<string,number>={}):Entity[]{
  const raw=deriveStudyEntities(parsed,profile,now,groups).filter(e=>e.kind!=='task');
  const oldSources=previous.filter(e=>e.kind==='source-event'||e.kind==='homework'),oldById=new Map(oldSources.map(e=>[e.id,e]));
  let sources=mergeStudy(oldSources,raw);
  const ambiguous=new Set<string>();for(const e of sources)if(e.kind==='source-event'&&object(e.data).proposed)ambiguous.add(String(object(e.data).seriesKey));
  sources=sources.map(e=>{
    const data=object(e.data);
    if(e.kind==='source-event'&&!oldById.has(e.id)&&ambiguous.has(String(data.seriesKey)))return {...e,data:json({...data,sourceReview:true,inactiveSource:true})};
    if(e.kind==='source-event'&&(!e.deleted||data.excludedByGroup)&&!raw.some(r=>r.id===e.id)&&parsed.events.some(r=>r.sourceId===e.id))return {...e,deleted:true,data:json({...data,excludedByGroup:true,sourceReview:false})};
    return e;
  });
  const active=sources.filter(e=>!e.deleted&&!object(e.data).inactiveSource);
  const tasks=deriveStudyEntities({recognized:true,issues:[],events:active.filter(e=>e.kind==='source-event').map(e=>object(e.data) as unknown as SourceEvent),homework:active.filter(e=>e.kind==='homework').map(e=>object(e.data) as unknown as Homework)},profile,now,groups).filter(e=>e.kind==='task').filter(e=>{
    const ref=object(object(e.data).sourceRef);if(ref.type!=='homework')return true;
    const stages=previous.filter(p=>p.kind==='task'&&object(object(p.data).sourceRef).id===ref.id&&/:(read|work|check|submit|complete)$/.test(p.id));
    return !stages.length||stages.some(p=>p.id===e.id);
  });
  const sourceMap=new Map(sources.map(e=>[e.id,e]));
  for(const task of tasks){const data=object(task.data),ref=object(data.sourceRef),source=sourceMap.get(String(ref.id));if(source&&object(source.data).sourceReview)task.data=json({...data,blockedReason:'source-review'});}
  const oldTasks=previous.filter(e=>e.kind==='task'&&object(e.data).sourceRef);
  const mergedTasks=mergeStudy(oldTasks,tasks).map(task=>{
    const data=object(task.data),ref=object(data.sourceRef),source=sourceMap.get(String(ref.id));
    if(source&&object(source.data).submitted===true)return {...task,data:json({...data,state:'submitted',remaining:0,sourceReview:false})};
    if(source&&(source.deleted||object(source.data).notApplicable||object(source.data).kind==='team'&&object(source.data).teamReady))return {...task,data:json({...data,blockedReason:'not-applicable'})};
    if(!tasks.some(t=>t.id===task.id)&&!['done','submitted'].includes(String(data.state))){
      if(ref.type==='homework'&&source&&!object(source.data).sourceReview&&/:(read|work|check|submit|complete)$/.test(task.id)){const kept={...data};delete kept.sourceReview;return {...task,data:json(kept)};}
      return {...task,data:json({...data,blockedReason:ref.type==='homework'&&source?'not-applicable':'source-review'})};
    }
    return task;
  });
  return [...previous.filter(e=>!['source-event','homework'].includes(e.kind)&&!(e.kind==='task'&&object(e.data).sourceRef)),...sources,...mergedTasks];
}
