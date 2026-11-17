import {Temporal} from '@js-temporal/polyfill';
import type {Profile,SourceEvent,Task} from '../../domain/contracts';
import {addDays,duration} from '../planner/time';
import {sourceInterval} from '../planner/windows';
export function replayTask(event:SourceEvent,profile:Profile):Task|null{
  if(event.kind!=='lecture')return null;
  const start=Temporal.Instant.from(sourceInterval(event).start).toZonedDateTimeISO(profile.studyTimezone),time=start.toPlainTime().toString({smallestUnit:'minute'});
  if(!profile.study.replayStartsMsk.includes(time)&&time<profile.study.replayFromMsk)return null;
  const minutes=duration(sourceInterval(event))+profile.study.notesMinutes;
  return {id:'replay:'+event.sourceId,minutes,remaining:minutes,priority:2,deadline:null,splittable:true,minBlock:5,dependsOn:[],state:'todo',category:'study',sourceRef:{type:'lecture',id:event.sourceId},desiredWindow:{date:addDays(start.toPlainDate().toString(),1),start:profile.sleep.normal.end,end:profile.study.replayBefore},...(event.recordingUrl?{}:{blockedReason:'waiting-recording'})};
}
