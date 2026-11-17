import {parse,type DefaultTreeAdapterTypes as Tree} from 'parse5';
import {Temporal} from '@js-temporal/polyfill';
import type {SourceEvent,SourceProvenance} from '../../domain/contracts';
import {BOOK_ID,STUDY_URL,safeLink,stableId,type Homework,type ParseOptions,type StudyParsed} from './types';
import {localToInstant} from '../planner/time';

const monthNames=['январ','феврал','март','апрел','ма','июн','июл','август','сентябр','октябр','ноябр','декабр'];
const dayNames=['понедельник','вторник','среда','четверг','пятница','суббота','воскресенье'];
type Link={offset:number;url:string;label:string};
type Cell={row:number;col:number;colspan:number;rowspan:number;text:string;links:Link[]};
const children=(node:Tree.Node)=>'childNodes' in node?node.childNodes:[];
const elements=(node:Tree.Node,name:string):Tree.Element[]=>children(node).flatMap(c=>'tagName' in c&&c.tagName===name?[c]:elements(c,name));
const attr=(node:Tree.Element,name:string)=>node.attrs.find(a=>a.name===name)?.value||'';
function content(node:Tree.Node){
  let text='';const links:Link[]=[];
  function visit(n:Tree.Node){
    if(n.nodeName==='#text'){text+=(n as Tree.TextNode).value;return;}
    if(!('tagName' in n)){for(const child of children(n))visit(child);return;}
    if(['script','style','template'].includes(n.tagName))return;
    if(n.tagName==='br'){text+='\n';return;}
    if(['p','div','li'].includes(n.tagName))text+='\n';const offset=text.length;
    for(const child of children(n))visit(child);
    if(n.tagName==='a'){const url=safeLink(attr(n,'href'));if(url)links.push({offset,url,label:text.slice(offset)});}
    if(['p','div','li'].includes(n.tagName))text+='\n';
  }
  visit(node);return {text:text.replace(/\u00a0/g,' '),links};
}
function cells(html:string):Cell[][]{
  const document=parse(html),tables=elements(document,'table'),table=tables.find(t=>attr(t,'class').includes('waffle'))||tables[0];if(!table)return [];
  const rows=elements(table,'tr').filter(r=>r.childNodes.some(c=>'tagName' in c&&c.tagName==='td'));
  if(rows.length>1500)throw Error('too_many_rows');const occupied=new Map<number,number>();
  return rows.map((row,index)=>{
    const header=row.childNodes.find((c):c is Tree.Element=>'tagName' in c&&c.tagName==='th');
    const sourceRow=header&&/^\d+$/.test(content(header).text.trim())?Number(content(header).text.trim()):index+1;
    let col=0;const result:Cell[]=[];
    for(const cell of row.childNodes.filter((c):c is Tree.Element=>'tagName' in c&&c.tagName==='td')){
      while((occupied.get(col)||0)>index)col++;
      const colspan=Number(attr(cell,'colspan')||1),rowspan=Number(attr(cell,'rowspan')||1);
      if(!Number.isInteger(colspan)||!Number.isInteger(rowspan)||colspan<1||colspan>128||rowspan<1||rowspan>1500||col>128)throw Error('invalid_grid');
      result.push({row:sourceRow,col,colspan,rowspan,...content(cell)});
      for(let c=col;c<col+colspan;c++)occupied.set(c,index+rowspan);col+=colspan;
    }
    return result;
  });
}
function column(n:number){let name='';for(n++;n;n=Math.floor((n-1)/26))name=String.fromCharCode(65+(n-1)%26)+name;return name;}
function monthOf(value:string){const lower=value.toLowerCase();return monthNames.findIndex((name,i)=>i===4?/^ма[йя]\b/.test(lower):lower.startsWith(name))+1;}
const knownSubject=(line:string)=>/^(автоматизация маркетинга|нейросети и no.?code|python для анализа данных|математика для анализа данных|семинар наставника|встреча с академическим)/i.test(line);
function eventCell(cell:Cell,date:string,provenance:SourceProvenance,issues:string[]):SourceEvent[]{
  const lines=[...cell.text.matchAll(/[^\n]+/g)].map(m=>({text:m[0].trim(),offset:m.index!})).filter(l=>l.text);
  type Candidate={event:SourceEvent;offset:number;descriptor:number};const candidates:Candidate[]=[];
  const boundaries:number[]=[];let subject='',kind:SourceEvent['kind']='seminar',group:number|null|undefined,descriptor=0;
  for(let i=0;i<lines.length;i++){
    const {text,offset}=lines[i],title=knownSubject(text)||!/[,:]/.test(text)&&!/^Тема|^Ссылка/i.test(text)&&/лекци|семинар|\d\s*группа/i.test(lines[i+1]?.text||'');
    if(title){subject=text;kind=/встреча|экзамен|зач[её]т/i.test(text)?'mandatory':'seminar';group=/наставник|встреча|экзамен/i.test(text)?null:undefined;descriptor=offset;boundaries.push(offset);}
    if(!title&&/лекци|семинар|\d\s*группа|общий/i.test(text)&&!/^Тема/i.test(text)){
      kind=/лекци/i.test(text)?'lecture':/экзамен|зач[её]т/i.test(text)?'mandatory':'seminar';
      const number=/(\d)\s*группа|группа\s*(\d)/i.exec(text);group=number?Number(number[1]||number[2]):kind==='lecture'||/общий/i.test(text)?null:undefined;descriptor=offset;boundaries.push(offset);
    }
    for(const match of text.matchAll(/(\d{1,2}:\d{2})\s*[-–—−]\s*(\d{1,2}:\d{2})/g)){
      if(!subject||group===undefined){issues.push(`${provenance.cell}: не определены дисциплина или группа`);continue;}
      try{Temporal.PlainTime.from(match[1]);Temporal.PlainTime.from(match[2]);}catch{issues.push(`${provenance.cell}: неверное время`);continue;}
      candidates.push({offset:offset+match.index!,descriptor,event:{sourceId:'',date,timezone:'Europe/Moscow',starts:match[1].padStart(5,'0'),ends:match[2].padStart(5,'0'),subject,group,kind,url:STUDY_URL,recordingUrl:null,provenance}});
    }
  }
  return candidates.map(candidate=>{
    const limit=boundaries.find(b=>b>candidate.descriptor)??Infinity;
    const links=cell.links.filter(l=>l.offset>=candidate.descriptor&&l.offset<limit);
    const join=links.find(l=>l.offset>=candidate.offset&&!/запис/i.test(l.label))||links.find(l=>!/запис/i.test(l.label));
    const recording=links.find(l=>/запис/i.test(l.label));
    return {...candidate.event,url:join?.url||STUDY_URL,recordingUrl:recording?.url||null};
  });
}
function homeworkCell(cell:Cell,date:string,provenance:SourceProvenance,issues:string[]):Homework|null{
  const lines=cell.text.split('\n').map(s=>s.trim()).filter(Boolean),subject=lines.find(knownSubject);
  if(!/дедлайн/i.test(cell.text))return null;
  const due=/дедлайн\s*:\s*(\d{1,2})\s+([а-яё]+)(?:\s+(20\d{2}))?\s*[,.]?\s*(\d{1,2}:\d{2})/i.exec(cell.text);
  if(!subject||!due||!monthOf(due[2])){issues.push(`${provenance.cell}: неполный официальный срок`);return null;}
  const title=(lines.find(l=>/домашн|лабораторн|выбор группы|команд|^ДЗ(?:\s|№|$)/i.test(l)&&l!==subject)||'Задание').replace(/[\uFE0F\u20E3]/g,'');
  const kind=/выбор группы|формирован.*команд/i.test(title)?'team':/лабораторн/i.test(title)?'laboratory':'homework';
  const year=Number(due[3]||date.slice(0,4)),month=monthOf(due[2]);
  try{
    const deadline=Temporal.PlainDate.from({year,month,day:Number(due[1])},{overflow:'reject'}).toString();
    const assignment=kind==='team'?'team':/\d+/.exec(title)?.[0]||title,academicYear=Number(date.slice(5,7))>=9?Number(date.slice(0,4)):Number(date.slice(0,4))-1;
    return {sourceId:stableId('hw',`${academicYear}|${subject}|${kind}|${assignment}`),subject,title,kind,officialDeadline:localToInstant(deadline,due[4].padStart(5,'0'),'Europe/Moscow'),timezone:'Europe/Moscow',url:cell.links[0]?.url||STUDY_URL,submissionUrl:cell.links.find(l=>/сдач|форма|выполненн|таблиц/i.test(l.label))?.url||null,provenance,submitted:null,remainingMinutes:null,progressPercent:null};
  }catch{issues.push(`${provenance.cell}: неверная дата срока`);return null;}
}
export function parseStudy(html:string,options:ParseOptions={}):StudyParsed{
  const result:StudyParsed={events:[],homework:[],issues:[],recognized:false};
  if(new TextEncoder().encode(html).length>1048576)throw Error('source_too_large');
  const tab=options.tab||(/дедлайн/i.test(html)?'deadlines':'schedule'),months=new Map<number,{month:number;year:number}>(),dates=new Map<number,string>(),weekdays=new Map<number,number>();let monthCount=0,dateCount=0;
  for(const row of cells(html))for(const cell of row){
    const text=cell.text.trim(),month=/^([А-Яа-яё]+)\s+(20\d{2})$/.exec(text);
    if(month&&monthOf(month[1])){monthCount++;for(let col=cell.col;col<cell.col+cell.colspan;col++){months.set(col,{month:monthOf(month[1]),year:Number(month[2])});dates.delete(col);}continue;}
    const weekday=dayNames.indexOf(text.toLowerCase());if(weekday>=0){weekdays.set(cell.col,weekday+1);continue;}
    const context=months.get(cell.col)||(weekdays.get(cell.col)===7?months.get(cell.col-1):undefined);
    if(/^\d{1,2}$/.test(text)&&context){
      const {year,month}=context;
      try{const date=Temporal.PlainDate.from({year,month,day:Number(text)},{overflow:'reject'});if(weekdays.has(cell.col)&&weekdays.get(cell.col)!==date.dayOfWeek)throw Error();dates.set(cell.col,date.toString());dateCount++;}catch{dates.delete(cell.col);result.issues.push(`${column(cell.col)}${cell.row}: дата не согласуется с календарём`);}continue;
    }
    const date=dates.get(cell.col);if(!date||!text)continue;
    const provenance:SourceProvenance={bookId:BOOK_ID,gid:tab==='schedule'?'0':'1610240192',cell:column(cell.col)+cell.row,sourceDate:date,timezone:'Europe/Moscow',checkedAt:options.checkedAt||'',confidence:'high'};
    if(tab==='schedule')result.events.push(...eventCell(cell,date,provenance,result.issues));
    else{const homework=homeworkCell(cell,date,provenance,result.issues);if(homework)result.homework.push(homework);}
  }
  const groups=new Map<string,SourceEvent[]>();for(const event of result.events){const key=`${event.date}|${event.subject}|${event.kind}|${event.group??'all'}`;const list=groups.get(key)||[];list.push(event);groups.set(key,list);}
  for(const [key,list] of groups)list.forEach((event,index)=>{event.seriesKey=stableId('series',key);event.sourceId=stableId('event',key+'|'+index);event.occurrenceCount=list.length;});
  result.recognized=monthCount>0&&dateCount>0&&weekdays.size>0;
  if(!result.recognized)result.issues.push('Не распознана календарная структура таблицы');return result;
}
export function parseCsvStudy(csv:string,options:ParseOptions={}):StudyParsed{
  const rows:string[][]=[];let row:string[]=[],value='',quoted=false;
  for(let i=0;i<csv.length;i++){const c=csv[i];if(c==='"'){if(quoted&&csv[i+1]==='"'){value+='"';i++;}else quoted=!quoted;}else if(!quoted&&(c===','||c==='\n'||c==='\r')){row.push(value);value='';if(c!==','){if(c==='\r'&&csv[i+1]==='\n')i++;rows.push(row);row=[];}}else value+=c;}
  if(quoted)throw Error('invalid_csv');row.push(value);if(row.some(Boolean))rows.push(row);
  const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br>');
  return parseStudy('<table class="waffle">'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+escape(c)+'</td>').join('')+'</tr>').join('')+'</table>',options);
}
