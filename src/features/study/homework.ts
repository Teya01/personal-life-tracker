import type {Task} from '../../domain/contracts';
import type {Homework} from './types';
export function homeworkTasks(homework:Homework,prerequisites:string[],now:string):Task[]{
  if(homework.submitted||homework.notApplicable||homework.kind==='team'&&homework.teamReady)return [];
  const base={priority:2,deadline:homework.officialDeadline,splittable:true,minBlock:1,category:'study',sourceRef:{type:'homework' as const,id:homework.sourceId}};
  const reason=homework.remainingMinutes===null?'estimate':homework.submitted===null&&Date.parse(homework.officialDeadline)<Date.parse(now)?'submission-status':undefined;
  if(reason)return [{...base,id:'hw-task:'+homework.sourceId,minutes:homework.remainingMinutes||0,remaining:homework.remainingMinutes||0,dependsOn:prerequisites,state:'todo',blockedReason:reason}];
  const total=homework.remainingMinutes!;if(total<=0)return [];
  const stages=total<4?[{name:'complete',minutes:total}]:homework.progressPercent&&homework.progressPercent>0?
    [{name:'work',minutes:total-Math.max(1,Math.round(total/6))-Math.max(1,Math.round(total/12))},{name:'check',minutes:Math.max(1,Math.round(total/6))},{name:'submit',minutes:Math.max(1,Math.round(total/12))}]:
    [{name:'read',minutes:Math.max(1,Math.round(total/12))},{name:'work',minutes:total-Math.max(1,Math.round(total/12))*2-Math.max(1,Math.round(total/6))},{name:'check',minutes:Math.max(1,Math.round(total/6))},{name:'submit',minutes:Math.max(1,Math.round(total/12))}];
  return stages.map((stage,index)=>({...base,id:`hw-task:${homework.sourceId}:${stage.name}`,minutes:stage.minutes,remaining:stage.minutes,dependsOn:index?[`hw-task:${homework.sourceId}:${stages[index-1].name}`]:prerequisites,state:'todo'}));
}
