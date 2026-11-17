import type {Task} from '../../domain/contracts';

export function recordProgress(task:Task,actualMinutes:number,remaining:number):Task{
  if(!Number.isSafeInteger(actualMinutes)||actualMinutes<0||!Number.isSafeInteger(remaining)||remaining<0)throw Error('invalid_progress');
  return {...task,actualMinutes:(task.actualMinutes||0)+actualMinutes,remaining,state:remaining===0?'done':'doing'};
}
