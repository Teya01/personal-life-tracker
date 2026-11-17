import {it,expect} from 'vitest';
import {runtime} from '../fixtures/runtime';
import type {Entity,Profile} from '../../src/domain/contracts';
import {createLearningWeek,sessionRows,finishSession,moveSession} from '../../src/features/learning/model';
import {lessons} from '../../src/features/learning/progress';
import {object,preparePlan,readPlan} from '../../src/features/planner/persistence';
import {applyMenu,defaultEquipment} from '../../src/features/meals/model';
import {buildMenu} from '../../src/features/meals/menu';
it('настоящий HTTP commit хранит ответы/повторения атомарно и отклоняет устаревшую пересдачу',async()=>{
 const app=await runtime();try{const c=app.client();await app.enroll(c);let s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;const p=s.entities.find(e=>e.id==='profile')!.data as unknown as Profile,now='2026-11-16T02:00:00Z';
 async function commit(changes:Entity[]){const r=await c.request('POST','/api/commit',{opId:crypto.randomUUID(),baseRevision:s.revision,changes});expect(r.status,JSON.stringify(r.body)).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;}
 await commit(createLearningWeek(s.entities,p,'2026-11-16',now));expect(s.entities.filter(e=>e.kind==='task'&&object(e.data).workflow==='activity')).toHaveLength(7);const first=sessionRows(s.entities,'2026-11-16')[0],old=s;
 const assessment=finishSession(s.entities,p,first.id,'budget',[0,1,2,1,0],'60000 − 45000 = 15000','Учебный итог','2026-11-16T03:00:00Z',25,'2026-11-16T04:00:00Z');await commit(assessment);expect(s.entities.filter(e=>e.kind==='invest-assessment')).toHaveLength(1);
 expect((await c.request('POST','/api/commit',{opId:'stale-assessment',baseRevision:old.revision,changes:assessment})).status).toBe(409);
 await commit(moveSession(s.entities,p,first.id,'2026-11-18','2026-11-19T04:00:00Z'));expect(s.entities.filter(e=>e.kind==='task'&&object(e.data).sessionId===first.id&&object(e.data).offset===7).map(e=>object(e.data).reviewDate)).toEqual(['2026-11-25']);expect(s.entities.filter(e=>e.kind==='invest-assessment')).toHaveLength(1);
 }finally{await app.close();}
});
it('соседние недели меню и учебные повторы сохраняются в лимите commit, без пропавших сущностей активности',async()=>{
 const app=await runtime();try{const c=app.client();await app.enroll(c);let s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;const p=s.entities.find(e=>e.id==='profile')!.data as unknown as Profile,now='2026-11-16T02:00:00Z';
 const initial=createLearningWeek(s.entities,p,'2026-11-16',now);expect((await c.request('POST','/api/commit',{opId:'learn-week',baseRevision:s.revision,changes:initial})).status).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 const menu=applyMenu(s.entities,p,buildMenu('2026-11-30'),defaultEquipment,now);const r=await c.request('POST','/api/commit',{opId:'three-weeks-menu',baseRevision:s.revision,changes:menu});expect(r.status,JSON.stringify(r.body)).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 const future=preparePlan(s.entities,p,now,'2026-11-23');expect((await c.request('POST','/api/commit',{opId:'select-next',baseRevision:s.revision,changes:future})).status).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 expect(s.entities.filter(e=>e.kind==='task'&&object(e.data).tag==='invest-review')).toHaveLength(6);expect(readPlan(s.entities)!.result.blocks.every(b=>s.entities.some(e=>e.id===b.taskId))).toBe(true);expect(s.entities.filter(e=>e.kind==='task'&&object(e.data).workflow==='activity')).toHaveLength(14);
 }finally{await app.close();}
});
it('двадцать недель настоящих HTTP сохранений не достигают413 и не блокируют очередь',async()=>{
 const {addDays}=await import('../../src/features/planner/time');const app=await runtime();try{const c=app.client();await app.enroll(c);let s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;const p=s.entities.find(e=>e.id==='profile')!.data as unknown as Profile;
 for(let i=0;i<20;i++){const date=addDays('2026-11-16',i*7),changes=createLearningWeek(s.entities,p,date,date+'T02:00:00Z'),mutation={opId:crypto.randomUUID(),baseRevision:s.revision,changes};expect(new TextEncoder().encode(JSON.stringify(mutation)).length).toBeLessThan(262144);const r=await c.request('POST','/api/commit',mutation);expect(r.status,`week${i}:`+JSON.stringify(r.body)).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;}
 expect(s.entities.filter(e=>e.kind==='invest-session')).toHaveLength(40);
 }finally{await app.close();}
});
it('запрос сверх лимита UTF8 отклоняется до outbox, следующая допустимая запись не блокируется',async()=>{
 const {IDBFactory}=await import('fake-indexeddb');const {LocalDatabase}=await import('../../src/features/sync/db');const db=new LocalDatabase('bounded-'+crypto.randomUUID(),{indexedDB:new IDBFactory()});try{let rejected='';try{await db.appendChanges([{id:'large',kind:'note',revision:0,deleted:false,data:{text:'я'.repeat(140000)}}],0);}catch(e){rejected=(e as Error).message;}expect(rejected).toBe('mutation_too_large');expect((await db.read()).pending).toHaveLength(0);await db.appendChanges([{id:'small',kind:'note',revision:0,deleted:false,data:{text:'Обычная запись'}}],0);expect((await db.read()).pending).toHaveLength(1);}finally{await db.close();}
});
