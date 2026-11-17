import {it,expect} from 'vitest';
import {runtime} from '../fixtures/runtime';
import {applyMenu,purchaseChanges,readMealState,defaultEquipment,confirmBatch,redoBatch} from '../../src/features/meals/model';
import {buildMenu,replaceMeal} from '../../src/features/meals/menu';
import {object,preparePlan} from '../../src/features/planner/persistence';
import type {Entity,Profile} from '../../src/domain/contracts';
it('настоящее атомарное сохранение меню, цепочек и покупки проходит через ограниченный HTTP commit',async()=>{
 const app=await runtime();try{const c=app.client();await app.enroll(c);let s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;const p=s.entities.find(e=>e.id==='profile')!.data as unknown as Profile;
 const changes=applyMenu(s.entities,p,buildMenu('2026-11-23'),defaultEquipment,new Date().toISOString()),saved=await c.request('POST','/api/commit',{opId:'meal-initial',baseRevision:s.revision,changes});expect(saved.status,JSON.stringify(saved.body)).toBe(200);
 s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;expect(s.entities.filter(e=>e.kind==='meal')).toHaveLength(21);expect(readMealState(s.entities,'2026-11-23').groceries.estimateRub).toBeLessThanOrEqual(5000);
 const purchase=purchaseChanges(s.entities,'2026-11-23','chicken',true);expect((await c.request('POST','/api/commit',{opId:'meal-purchase',baseRevision:s.revision,changes:purchase})).status).toBe(200);
 const old=s;s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;let menu=readMealState(s.entities,'2026-11-23').menu!;for(const m of menu.meals.filter(m=>m.recipeId==='chicken'))menu=replaceMeal(menu,m.id,'lentils');
 const stale=await c.request('POST','/api/commit',{opId:'stale-menu',baseRevision:old.revision,changes:applyMenu(old.entities,p,menu,defaultEquipment,new Date().toISOString())});expect(stale.status).toBe(409);
 const changed=await c.request('POST','/api/commit',{opId:'fresh-menu',baseRevision:s.revision,changes:applyMenu(s.entities,p,menu,defaultEquipment,new Date().toISOString())});expect(changed.status,JSON.stringify(changed.body)).toBe(200);
 s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;expect(readMealState(s.entities,'2026-11-23').groceries.items.find(i=>i.foodId==='chicken')!.surplus).toBeGreaterThan(0);expect(s.entities.filter(e=>e.kind==='task'&&object(e.data).passiveAfter).every(e=>Number(object(e.data).minutes)<100)).toBe(true);
 }finally{await app.close();}
});

it('меню сохраняется в HTTP-лимите после заполненного учебного календаря, без потери событий',async()=>{
 const app=await runtime();try{const c=app.client();await app.enroll(c);let s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;const p=s.entities.find(e=>e.id==='profile')!.data as unknown as Profile;
 const context:Entity[]=Array.from({length:60},(_,i)=>{const date='2026-11-'+String(16+Math.floor(i/10)).padStart(2,'0'),slot=i%10,hour=String(9+Math.floor(slot/6)).padStart(2,'0'),minute=String(slot%6*10).padStart(2,'0'),end=String(slot%6*10+5).padStart(2,'0');return {id:'source-event:context:'+i,kind:'source-event',revision:0,deleted:false,data:{sourceId:'context:'+i,date,timezone:'Asia/Novosibirsk',starts:hour+':'+minute,ends:hour+':'+end,subject:'Подробное учебное событие для проверки сохранения меню '.repeat(3),group:null,kind:'mandatory',url:'https://example.org/class',selected:true}};});
 const base=[...context,...preparePlan([...s.entities,...context],p,new Date().toISOString())];expect((await c.request('POST','/api/commit',{opId:'context',baseRevision:s.revision,changes:base})).status).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;
 const result=await c.request('POST','/api/commit',{opId:'rich-menu',baseRevision:s.revision,changes:applyMenu(s.entities,p,buildMenu('2026-11-23'),defaultEquipment,new Date().toISOString())});expect(result.status,JSON.stringify(result.body)).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;expect(s.entities.filter(e=>e.kind==='source-event')).toHaveLength(60);expect(s.entities.filter(e=>e.kind==='meal')).toHaveLength(21);
 }finally{await app.close();}
});

it('факт, исправление даты и повторная партия сохраняются атомарно с отменой просроченных разогревов',async()=>{
 const app=await runtime();try{const c=app.client();await app.enroll(c);let s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;const p=s.entities.find(e=>e.id==='profile')!.data as unknown as Profile,week='2026-11-23',now='2026-11-17T02:00:00Z';
 const commit=async(changes:Entity[])=>{const r=await c.request('POST','/api/commit',{opId:crypto.randomUUID(),baseRevision:s.revision,changes});expect(r.status,JSON.stringify(r.body)).toBe(200);s=(await c.request<{entities:Entity[];revision:number}>('GET','/api/snapshot')).body;};
 await commit(applyMenu(s.entities,p,buildMenu(week),defaultEquipment,now));const state=readMealState(s.entities,week),batch=state.prep.batches.find(b=>b.recipeId==='chicken')!;
 await commit([{id:'meal-stock:'+week,kind:'meal-stock',revision:0,deleted:false,data:{items:state.groceries.items.map(i=>({foodId:i.foodId,amount:i.required*3,unit:i.unit}))}}]);
 await commit(confirmBatch(s.entities,p,week,batch.id,'2026-11-16T06:00:00Z',20,true,now));expect(s.entities.filter(e=>e.kind==='task'&&object(e.data).blockedReason==='storage-review')).not.toHaveLength(0);
 await commit(confirmBatch(s.entities,p,week,batch.id,'2026-11-17T01:00:00Z',20,true,now));expect(readMealState(s.entities,week).prepared).toHaveLength(1);
 await commit(redoBatch(s.entities,p,week,batch.id,now));const next=readMealState(s.entities,week).prep.batches.find(b=>b.recipeId==='chicken')!;expect(next.id).not.toBe(batch.id);
 await commit(confirmBatch(s.entities,p,week,next.id,'2026-11-22T08:00:00Z',20,true,'2026-11-22T09:00:00Z'));expect(readMealState(s.entities,week).prepared).toHaveLength(2);
 }finally{await app.close();}
});
