import {describe,it,expect} from 'vitest';
import type {Entity} from '../src/domain/contracts';
import {exportSnapshot,validateSnapshot} from '../src/features/export/json';
import {exportCsv} from '../src/features/export/csv';
import {exportIcs} from '../src/features/export/ics';
const task:Entity={id:'task:a',kind:'task',revision:2,deleted:false,data:{title:'=1+2',state:'done',minutes:30}};
describe('portable exports',()=>{
 it('preserves IDs, tombstones, links and pending values; detects alteration and unsupported formats',async()=>{
  const rows=[task,{...task,id:'task:b',deleted:true,data:{sourceRef:'task:a'}}];
  const file=await exportSnapshot({ownerId:'owner-a',revision:2,pendingCount:1,entities:rows});
  expect((await validateSnapshot(JSON.parse(JSON.stringify(file)))).entities).toEqual(rows);
  await expect(validateSnapshot({...file,entities:[{...task,data:{title:'changed'}}]})).rejects.toThrow();
  await expect(validateSnapshot({...file,schemaVersion:2})).rejects.toThrow();
  await expect(validateSnapshot({...file,format:'other-app'})).rejects.toThrow();
  await expect(exportSnapshot({ownerId:'owner-a',revision:2,entities:[task,task]})).rejects.toThrow();
 });
 it('quotes CSV cells and neutralizes formula prefixes including whitespace and fullwidth variants',()=>{
  for(const title of ['=1+2','+cmd','-1+2','@SUM(A1)',' \t=2','＝1+2','\r\n=3']){
   const csv=exportCsv([{...task,data:{title}}]);expect(csv).toContain('"\''+title+'"');
  }
  expect(exportCsv([{...task,data:{title:'a,"b\nc'}}])).toContain('"a,""b\nc"');
 });
 it('exports UTC calendar times, stable UIDs after moves, UTF8 folding and escaped text',async()=>{
  const make=(start:string)=>[{id:'active-plan',kind:'plan',revision:3,deleted:false,data:{version:1,weekStart:'2026-11-16',createdAt:'2026-11-17T01:00:00Z',historyId:'history:a',result:{blocks:[{id:'plan:task:a:'+start+':0',taskId:'task:a',start,end:'2026-11-17T04:00:00Z',locked:false}],protected:[],windows:[],unplaced:[],conflicts:[]}}}, {...task,data:{title:'Длинное название, с точкой; и строкой\n'+ 'я'.repeat(80)}}] as Entity[];
  const a=await exportIcs(make('2026-11-17T03:00:00Z'),'owner-a'),b=await exportIcs(make('2026-11-17T03:30:00Z'),'owner-a');
  expect(a.match(/UID:[^\r]+/)?.[0]).toBe(b.match(/UID:[^\r]+/)?.[0]);
  expect(a).toContain('DTSTART:20261117T030000Z');expect(a.replace(/\r\n /g,'')).toContain('название\\, с точкой\\; и строкой\\n');
  for(const line of a.split('\r\n'))expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
 });
});
