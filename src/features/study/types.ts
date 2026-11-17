import type {SourceEvent,SourceProvenance} from '../../domain/contracts';
export const BOOK_ID='1KhC6MmvjmeRA1uV54ZYmF5cb1FIWmhtbE8oh7OuB5CY';
export const STUDY_URL=`https://docs.google.com/spreadsheets/d/${BOOK_ID}/htmlview`;
export type Homework={sourceId:string;subject:string;title:string;kind:'homework'|'laboratory'|'team';officialDeadline:string;timezone:string;url:string;submissionUrl:string|null;provenance:SourceProvenance;submitted:boolean|null;remainingMinutes:number|null;progressPercent:number|null;teamReady?:boolean;notApplicable?:boolean;prerequisites?:string[]};
export type StudyParsed={events:SourceEvent[];homework:Homework[];issues:string[];recognized:boolean};
export type ParseOptions={tab?:'schedule'|'deadlines';checkedAt?:string};
export function stableId(prefix:string,text:string){
  let hash=14695981039346656037n;for(const byte of new TextEncoder().encode(text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim())){hash^=BigInt(byte);hash=BigInt.asUintN(64,hash*1099511628211n);}
  return prefix+':'+hash.toString(16).padStart(16,'0');
}
export function safeLink(value:string):string|null{
  try{let url=new URL(value);if(url.hostname==='www.google.com'&&url.pathname==='/url'){url=new URL(url.searchParams.get('q')||url.searchParams.get('url')||'');}return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
