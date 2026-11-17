import {catalog} from '../../src/features/olympiads/catalog';
import type {Catalog} from '../../src/features/olympiads/catalog';
const day=(s:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Moscow',day:'numeric'}).format(new Date(s));
const time=(s:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(s));
export function officialFixture(reference:Catalog=catalog){
 const timetable=`<h1>${reference.season} учебный год</h1>`+reference.directions.map(d=>{
 const count=d.durationMinutes>=60?`${Math.floor(d.durationMinutes/60)} часа${d.durationMinutes%60?' '+d.durationMinutes%60+' минут':''}`:`${d.durationMinutes} минут`;
 return `<details id="${d.id}"><summary>${d.name}</summary><p>У вас будет ${count} на выполнение заданий.</p>`+(d.windows.length===1?`<p>с ${time(d.windows[0].start)} ${day(d.windows[0].start)} ноября по ${time(d.windows[0].end)} ${day(d.windows[0].end)} ноября</p>`:`<ul>${d.windows.map(w=>`<li>${day(w.start)} ноября с ${time(w.start)} по ${time(w.end)}</li>`).join('')}</ul>`)+(d.hardStop?'<p>Времени останется только до окончания. Не позднее последнего старта.</p>':'<p>У вас останется также полная длительность.</p>')+'</details>';
 }).join('');
 const materials=`<h1>${reference.season} учебный год</h1><table>`+reference.directions.map(d=>`<tr><td>${d.name}</td><td><a href="${d.specification.url}">Специализированная Спецификация</a><a href="${d.demo.url}">Специализированная Демоверсия</a>${d.communities.map(l=>`<a href="${l.url}">${l.label}</a>`).join('')}</td></tr>`).join('')+'</table>';
 return {timetable,materials};
}
