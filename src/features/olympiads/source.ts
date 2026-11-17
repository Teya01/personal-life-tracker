import {parse} from 'parse5';
import {Temporal} from '@js-temporal/polyfill';
import type {Catalog,SourceLink} from './catalog';
type Node={nodeName:string;tagName?:string;value?:string;attrs?:{name:string;value:string}[];childNodes?:Node[]};
const text=(n:Node):string=>['script','style'].includes(n.tagName||'')?'':n.nodeName==='#text'?n.value||'':(n.childNodes||[]).map(text).join(' ');
const clean=(n:Node)=>text(n).replace(/\s+/g,' ').trim();
const all=(n:Node,test:(n:Node)=>boolean,out:Node[]=[]):Node[]=>{if(test(n))out.push(n);for(const child of n.childNodes||[])all(child,test,out);return out;};
const attr=(n:Node,key:string)=>n.attrs?.find(a=>a.name===key)?.value||'';
export function officialUrl(value:string,pdf=false):string{
 const url=new URL(value,'https://yandex.ru/profi/first_stage');
 const allowed=pdf?['admin.profi.yandex.ru']:['admin.profi.yandex.ru','yandex.ru','vk.me','vk.com','t.me','max.ru'];
 if(url.protocol!=='https:'||url.username||url.password||url.port||!allowed.includes(url.hostname)||pdf&&(!url.pathname.startsWith('/profi/shared-docs/')||url.search||url.hash))throw Error('source_structure');return url.href;
}
export function parseOfficial(timetable:string,materials:string,reference:Catalog,checkedAt:string):Catalog{
 const timeDoc=parse(timetable) as unknown as Node,materialDoc=parse(materials) as unknown as Node;
 const year=Number(reference.season.slice(0,4));
 for(const doc of [timeDoc,materialDoc])if(!clean(doc).includes(reference.season+' учебный год'))throw Error('source_season');
 const at=(day:string,time:string)=>Temporal.PlainDateTime.from(`${year}-11-${day.padStart(2,'0')}T${time.padStart(5,'0')}`).toZonedDateTime(reference.timezone).toInstant().toString({fractionalSecondDigits:3});
 const directions=reference.directions.map(original=>{
  const rows=all(timeDoc,n=>n.tagName==='details'&&attr(n,'id')===original.id);if(rows.length!==1)throw Error('source_structure');const row=rows[0];
  if(all(row,n=>n.tagName==='summary').map(clean).join('')!==original.name)throw Error('source_structure');
  const body=clean(row),duration=/у вас будет\s+(\d+)\s*(час(?:а|ов)?|минут(?:ы|а)?)(?:\s+(\d+)\s*минут)?/iu.exec(body);if(!duration)throw Error('source_structure');
  const minutes=Number(duration[1])*(duration[2].startsWith('час')?60:1)+Number(duration[3]||0);if(minutes!==original.durationMinutes)throw Error('source_duration_changed');
  let windows=all(row,n=>n.tagName==='li').map(n=>{const match=/(\d+)\s+ноября\s+с\s+(\d{1,2}:\d{2})\s+по\s+(\d{1,2}:\d{2})/u.exec(clean(n));if(!match)throw Error('source_structure');return {start:at(match[1],match[2]),end:at(match[1],match[3])};});
  if(!windows.length){const match=/с\s+(\d{1,2}:\d{2})\s+(\d+)\s+ноября\s+по\s+(\d{1,2}:\d{2})\s+(\d+)\s+ноября/u.exec(body);if(!match)throw Error('source_structure');windows=[{start:at(match[2],match[1]),end:at(match[4],match[3])}];}
  windows.sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));if(windows.some(w=>Date.parse(w.start)>Date.parse(w.end)))throw Error('source_structure');
  if(original.hardStop?!/останется только|не позднее/u.test(body):!/останется также/u.test(body))throw Error('source_structure');
  const tableRows=all(materialDoc,n=>n.tagName==='tr'&&(n.childNodes||[]).some(c=>c.tagName==='td'&&clean(c)===original.name));if(tableRows.length!==1)throw Error('source_structure');
  const links:SourceLink[]=all(tableRows[0],n=>n.tagName==='a').map(a=>({label:clean(a),url:officialUrl(attr(a,'href'))}));
  const specific=links.filter(l=>/Специализированная|обеих/u.test(l.label)),spec=specific.find(l=>/[Сс]пецификация/u.test(l.label)),demo=specific.find(l=>/[Дд]емоверсия/u.test(l.label));
  if(!spec||!demo)throw Error('source_structure');
  return {...original,windows,hardStop:original.hardStop?windows.at(-1)!.end:null,specification:{...original.specification,url:officialUrl(spec.url,true)},demo,communities:links.filter(l=>/^Чат/u.test(l.label)),additional:specific.filter(l=>!/[Сс]пецификац|[Дд]емоверсия/u.test(l.label))};
 });
 return {...reference,checkedAt,directions};
}
