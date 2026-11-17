import raw from '../../../content/investing/catalog.json' with {type:'json'};
import type {Entity} from '../../domain/contracts';
import {object} from '../planner/persistence';
export const lessons=raw.lessons;
export const roadmap=raw.roadmap;
export type Lesson=typeof lessons[number];
export function canAdvance(correct:number,total:number){return Number.isSafeInteger(correct)&&Number.isSafeInteger(total)&&total>0&&correct>=0&&correct<=total&&correct/total>=.8;}
export function grade(lessonId:string,answers:number[]){
 const l=lessons.find(l=>l.id===lessonId);if(!l||answers.length!==l.questions.length||answers.some((a,i)=>!Number.isInteger(a)||a<0||a>=l.questions[i].options.length))throw Error('answers_invalid');
 const errors=l.questions.flatMap((q,i)=>q.correct===answers[i]?[]:[{questionId:q.id,answer:answers[i],correct:q.correct,explanation:q.explanation}]);return {correct:l.questions.length-errors.length,total:l.questions.length,errors};
}
export function mastered(entities:Entity[],id:string){return entities.some(e=>e.kind==='invest-assessment'&&!e.deleted&&object(e.data).lessonId===id&&canAdvance(Number(object(e.data).correct),Number(object(e.data).total))&&entities.some(s=>s.kind==='invest-session'&&!s.deleted&&s.id===object(e.data).sessionId&&Boolean(object(s.data).completedAt)&&Number(object(s.data).run||0)===Number(object(e.data).run||0)));}
export function lessonAvailable(entities:Entity[],id:string){const index=lessons.findIndex(l=>l.id===id);return index>=0&&lessons.slice(0,index).every(l=>mastered(entities,l.id));}
