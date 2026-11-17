import {expect,it} from 'vitest';
import {makeProfile} from '../fixtures/profile';
import type {Entity,Json} from '../../src/domain/contracts';
import {preparePlan,prepareUndo,prepareProgress,readPlan} from '../../src/features/planner/persistence';
import {runtime} from '../fixtures/runtime';
import {planMovements} from '../../src/features/planner/persistence';

const profile=makeProfile(),now='2026-11-16T02:00:00.000Z';
const task:Entity={id:'task',kind:'task',revision:0,deleted:false,data:{id:'task',title:'Работа',minutes:180,remaining:180,priority:1,deadline:null,splittable:true,minBlock:15,dependsOn:[],state:'todo',category:'work'}};
const merge=(entities:Entity[],changes:Entity[])=>[...new Map([...entities,...changes].map(e=>[e.id,e])).values()];
it('план и его история сохраняются одной серверной операцией',async()=>{
  const app=await runtime();try{
    const client=app.client();await app.enroll(client);
    const changes=preparePlan([task],profile,now);expect(changes.filter(e=>e.kind==='plan-history')).toHaveLength(1);
    const saved=await client.request('POST','/api/commit',{opId:'plan-once',baseRevision:0,changes:[task,...changes]});expect(saved.status).toBe(200);
    const snapshot=await client.request<{entities:Entity[]}>('GET','/api/snapshot');const rows=snapshot.body.entities.filter(e=>e.kind==='plan'||e.kind==='plan-history');
    expect(rows).toHaveLength(2);expect(rows.every(e=>e.revision===1)).toBe(true);expect(readPlan(snapshot.body.entities)?.result.blocks.filter(b=>b.taskId==='task')).toHaveLength(2);
  }finally{await app.close();}
});
it('отмена возвращает прошлое размещение, новая задача остаётся без времени',()=>{
  let entities=merge([task],preparePlan([task],profile,now));const before=readPlan(entities)!.result.blocks;
  const urgent={...task,id:'new',data:{...(task.data as object),id:'new',urgent:true,minutes:30,remaining:30} as Json};entities.push(urgent);
  entities=merge(entities,preparePlan(entities,profile,now));expect(readPlan(entities)!.result.blocks.some(b=>b.taskId==='new')).toBe(true);
  entities=merge(entities,prepareUndo(entities,profile,now));expect(readPlan(entities)!.result.blocks).toEqual(before);expect(entities.find(e=>e.id==='new')).toEqual(urgent);
  expect(readPlan(entities)!.result.unplaced).toContainEqual({taskId:'new',minutes:30,reason:'not-planned'});
});
it('факт закрывает уточнение прошлого блока, а пересчёт размещает только оставшиеся 120 минут',()=>{
  let entities=merge([task],preparePlan([task],profile,now));const later='2026-11-16T08:00:00.000Z';
  entities=merge(entities,preparePlan(entities,profile,later));expect(readPlan(entities)!.result.unplaced[0].reason).toBe('needs-review');
  entities=merge(entities,prepareProgress(entities,'task',60,120,later));entities=merge(entities,preparePlan(entities,profile,later));
  const plan=readPlan(entities)!;expect(plan.result.blocks.filter(b=>b.taskId==='task'&&b.state==='planned').reduce((n,b)=>n+(Date.parse(b.end)-Date.parse(b.start))/60000,0)).toBe(120);
  expect(entities.find(e=>e.id==='task')?.data).toMatchObject({actualMinutes:60,remaining:120});
  entities=merge(entities,prepareUndo(entities,profile,later));expect(entities.find(e=>e.id==='task')?.data).toMatchObject({actualMinutes:60,remaining:120});
});
it('отмена не возвращает зависимую задачу, если новый закреплённый блок не даёт вернуть предпосылку',()=>{
  const parent={...task,id:'parent',data:{...(task.data as object),id:'parent',minutes:60,remaining:60,priority:2} as Json};
  const child={...task,id:'child',data:{...(task.data as object),id:'child',minutes:60,remaining:60,dependsOn:['parent']} as Json};
  let entities=merge([parent,child],preparePlan([parent,child],profile,now));
  const urgent={...task,id:'urgent',data:{...(task.data as object),id:'urgent',minutes:60,remaining:60,urgent:true} as Json};entities.push(urgent);entities=merge(entities,preparePlan(entities,profile,now));
  const current=readPlan(entities)!;current.result.blocks=current.result.blocks.map(b=>b.taskId==='urgent'?{...b,locked:true}:b);
  entities=merge(entities,[{...entities.find(e=>e.id==='active-plan')!,data:current as unknown as Json}]);entities=merge(entities,prepareUndo(entities,profile,now));
  expect(readPlan(entities)!.result.blocks.some(b=>b.taskId==='child')).toBe(false);expect(readPlan(entities)!.result.unplaced).toContainEqual({taskId:'child',minutes:60,reason:'dependency'});
});
it('отмена сохраняет рабочий резерв при закреплённой срочной личной задаче',()=>{
  const personal={...task,data:{...(task.data as object),minutes:60,remaining:60,category:'personal',urgent:true} as Json};
  let entities=merge([personal],preparePlan([personal],profile,now));const current=readPlan(entities)!;current.result.blocks=current.result.blocks.map(b=>({...b,locked:true}));
  entities=merge(entities,[{...entities.find(e=>e.id==='active-plan')!,data:current as unknown as Json}]);entities=merge(entities,prepareUndo(entities,profile,now));
  const reserve=readPlan(entities)!.result.windows.filter(w=>w.kind==='reserve'&&w.start.startsWith('2026-11-16')).reduce((n,w)=>n+(Date.parse(w.end)-Date.parse(w.start))/60000,0);expect(reserve).toBe(60);
});
it('история даёт сравнить старое и новое время изменённой задачи',()=>{
  let entities=merge([task],preparePlan([task],profile,now));const before=readPlan(entities)!;
  entities=merge(entities,[{...task,data:{...(task.data as object),remaining:120} as Json}]);entities=merge(entities,preparePlan(entities,profile,now));const after=readPlan(entities)!;
  const moves=planMovements(before,after);expect(moves).toHaveLength(1);expect(moves[0].before).toHaveLength(2);expect(moves[0].after[1].end).toBe('2026-11-16T09:00:00.000Z');
});
it('отмена после снятия закрепления возвращает время, сохраняя явное решение не закреплять его',()=>{
  let entities=merge([task],preparePlan([task],profile,now)),plan=readPlan(entities)!;
  plan.result.blocks.find(b=>b.taskId==='task')!.locked=true;entities=merge(entities,[{...entities.find(e=>e.id==='active-plan')!,data:plan as unknown as Json}]);entities=merge(entities,preparePlan(entities,profile,now));
  plan=readPlan(entities)!;plan.result.blocks.find(b=>b.taskId==='task')!.locked=false;entities=merge(entities,[{...entities.find(e=>e.id==='active-plan')!,data:plan as unknown as Json}]);entities=merge(entities,prepareUndo(entities,profile,now));
  const blocks=readPlan(entities)!.result.blocks.filter(b=>b.taskId==='task');expect(blocks.reduce((n,b)=>n+(Date.parse(b.end)-Date.parse(b.start))/60000,0)).toBe(180);expect(blocks.every(b=>!b.locked)).toBe(true);
});
