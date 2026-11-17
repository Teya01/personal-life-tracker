import {Temporal} from '@js-temporal/polyfill';
export function reviewDates(lessonDate:string){const d=Temporal.PlainDate.from(lessonDate,{overflow:'reject'});if(d.toString()!==lessonDate)throw Error('date_invalid');return [1,3,7].map(days=>d.add({days}).toString());}
