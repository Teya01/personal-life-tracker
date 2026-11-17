import {it,expect} from 'vitest';
import {catalog,buildMenu,replaceMeal,checkRecipe,type Menu,type Recipe,type PriceBasis} from '../../src/features/meals/menu';
import {buildGroceries} from '../../src/features/meals/shopping';
import {planPrep} from '../../src/features/meals/prep';
import {householdTasks} from '../../src/features/meals/household';
import {applyMenu,purchaseChanges,readMealState,confirmBatch,redoBatch} from '../../src/features/meals/model';
import {makeProfile} from '../fixtures/profile';
import {preparePlan,prepareMove,prepareProgress,prepareUndo,readPlan,object} from '../../src/features/planner/persistence';
import {deriveReminders} from '../../worker/reminders';
import {schedule} from '../../src/features/planner/schedule';
import type {Entity,Task} from '../../src/domain/contracts';
const profile=makeProfile(),week='2026-11-23',now='2026-11-17T02:00:00Z';
const equipment={available:['hob','oven','microwave'],freezerContainers:null as number|null,prepStart:'13:00',cycleMinutes:90,dryMinutes:480};
const merge=(a:Entity[],b:Entity[])=>[...new Map([...a,...b].map(e=>[e.id,e])).values()];
const simple=(recipes:Recipe[],ids:string[]):Menu=>({...buildMenu(week),recipes,meals:ids.map((recipeId,i)=>({id:'test:'+i,date:'2026-11-'+String(23+i).padStart(2,'0'),slot:'lunch' as const,recipeId,servings:2}))});
it('меню содержит21 приём и42 порции, все рецепты совместимы с подтверждёнными ограничениями',()=>{
 const menu=buildMenu(week);expect(menu.meals).toHaveLength(21);expect(menu.meals.reduce((n,m)=>n+m.servings,0)).toBe(42);expect(new Set(menu.meals.map(m=>m.date)).size).toBe(7);expect(menu.recipes.every(r=>checkRecipe(r,equipment.available).length===0)).toBe(true);
});
it('три повтора дают6 порций и один запас вычитается один раз; совместимые единицы приводятся',()=>{
 const recipe={...catalog.recipes[0],id:'test',ingredients:[{foodId:'oats',amount:200,unit:'g',form:'raw'}]} as Recipe;
 const menu=simple([recipe],['test','test','test']),prices:PriceBasis={...catalog.prices,entries:{oats:{amount:500,unit:'g',rub:80,source:'https://example.org/stat',period:'2026-11',scope:'Россия'}}};
 const row=buildGroceries(menu,[{foodId:'oats',amount:.2,unit:'kg'}],prices).items[0];expect(row.required).toBe(600);expect(row.available).toBe(200);expect(row.need).toBe(400);expect(row.packages).toBe(1);expect(row.buyAmount).toBe(500);expect(row.estimateRub).toBe(80);
});
it('соль, масло и полные упаковки входят в смету; бюджет не увеличивается при превышении',()=>{
 const recipe={...catalog.recipes[0],id:'test',ingredients:[{foodId:'salt',amount:2,unit:'g',form:'raw'},{foodId:'oil',amount:10,unit:'ml',form:'raw'}]} as Recipe;
 const prices:PriceBasis={...catalog.prices,entries:{salt:{amount:1000,unit:'g',rub:40,source:'https://example.org/stat',period:'2026-11',scope:'Россия'},oil:{amount:1000,unit:'ml',rub:5200,source:'https://example.org/stat',period:'2026-11',scope:'Россия'}}};
 const result=buildGroceries(simple([recipe],['test']),[],prices);expect(result.estimateRub).toBe(5240);expect(result.overRub).toBe(240);expect(result.basisVerified).toBe(true);expect(result.checkoutVerified).toBe(false);
 const unknown=buildGroceries(simple([recipe],['test']),[],{...prices,entries:{...prices.entries,salt:{...prices.entries.salt,period:null}}});expect(unknown.basisVerified).toBe(false);
 expect(buildGroceries(simple([recipe],['test']),[],{...prices,entries:{}}).estimateRub).toBeNull();
});
it('составной соус проверяется до листовых ингредиентов, сырые фрукты запрещены, запечённые допустимы',()=>{
 const recipe={...catalog.recipes[0],ingredients:[{foodId:'sauce',amount:1,unit:'g',form:'cooked',components:[{foodId:'zucchini',amount:50,unit:'g',form:'cooked'}]}]} as Recipe;
 expect(checkRecipe(recipe,equipment.available)).toContain('Запрещённый ингредиент: zucchini');
 for(const foodId of ['apple','pear','peach']){expect(checkRecipe({...recipe,ingredients:[{foodId,amount:200,unit:'g',form:'raw'}]},equipment.available).length).toBeGreaterThan(0);expect(checkRecipe({...recipe,ingredients:[{foodId,amount:200,unit:'g',form:'cooked'}]},equipment.available)).toEqual([]);}
 expect(checkRecipe({...recipe,ingredients:[],equipment:['blender']},equipment.available).length).toBeGreaterThan(0);
});
it('замена пересчитывает покупки, готовку и сроки, купленные излишки сохраняются как запасы со стоимостью',()=>{
 let entities=applyMenu([],profile,buildMenu(week),equipment,now);let state=readMealState(entities,week);const before=state.groceries.items.find(i=>i.foodId==='chicken')!;expect(before.packages).toBeGreaterThan(0);
 entities=merge(entities,purchaseChanges(entities,week,'chicken',true));state=readMealState(entities,week);const spent=state.groceries.spentRub;expect(spent).toBeGreaterThan(0);
 let menu=state.menu!;for(const meal of menu.meals.filter(m=>m.recipeId==='chicken'))menu=replaceMeal(menu,meal.id,'lentils');
 entities=merge(entities,applyMenu(entities,profile,menu,equipment,now));state=readMealState(entities,week);expect(state.groceries.spentRub).toBe(spent);expect(state.groceries.items.find(i=>i.foodId==='chicken')!.surplus).toBeGreaterThan(0);expect(state.prep.batches.some(b=>b.recipeId==='chicken')).toBe(false);
});
it('будничная готовка считается суммарно, упаковка и уборка находятся внутри180минут',()=>{
 const menu=buildMenu(week),plan=planPrep(menu,equipment);expect(Object.entries(plan.dailyMinutes).filter(([d])=>d<'2026-11-28').every(([,v])=>v<=30)).toBe(true);expect(plan.blocks.some(b=>b.type==='pack')).toBe(true);expect(plan.blocks.some(b=>b.type==='clean')).toBe(true);expect(plan.elapsedMinutes).toBeLessThanOrEqual(180);expect(plan.excessMinutes).toBe(0);
 const recipe={...catalog.recipes[0],id:'slow',activeMinutes:120,passiveMinutes:120} as Recipe;expect(planPrep(simple([recipe],['slow']),equipment).excessMinutes).toBeGreaterThan(0);
});
it('неизвестная/нулевая вместимость не становится полной морозилкой,1контейнер даёт максимум2замороженные порции',()=>{
 const menu=buildMenu(week);for(const freezerContainers of [null,0,1]){const plan=planPrep(menu,{...equipment,freezerContainers});expect(plan.frozenContainers).toBeLessThanOrEqual(freezerContainers||0);expect(plan.batches.reduce((n,b)=>n+b.frozenMeals.length*2,0)).toBeLessThanOrEqual((freezerContainers||0)*2);expect(plan.batches.every(b=>b.mealIds.filter(id=>!b.frozenMeals.includes(id)).every(id=>{const m=menu.meals.find(m=>m.id===id)!;return Date.parse(m.date+'T'+(m.slot==='breakfast'?'02:30':m.slot==='lunch'?'07:00':'13:00')+':00Z')-Date.parse(b.plannedReadyAt)<=b.fridgeHours*3600000;}))).toBe(true);}
});
it('покупки60сдорогой, уборка90 и стирка40; машинный цикл и высыхание не входят в человеческие минуты',()=>{
 const tasks=householdTasks(week,profile,equipment).filter(e=>e.kind==='task').map(e=>object(e.data));expect(tasks.find(t=>t.tag==='shopping')!.minutes).toBe(60);expect(tasks.find(t=>t.tag==='cleaning')!.minutes).toBe(90);expect(tasks.filter(t=>String(t.tag).startsWith('laundry-')).reduce((n,t)=>n+Number(t.minutes),0)).toBe(40);expect(tasks.find(t=>t.tag==='laundry-load')!.passiveAfter).toMatchObject({resource:'washer',minutes:90});expect(tasks.find(t=>t.tag==='laundry-hang')!.passiveAfter).toMatchObject({resource:'rack',minutes:480});
});
it('общий планировщик ждёт окончания пассивного процесса, не блокируя время человека',()=>{
 const tasks:Task[]=[{id:'load',minutes:10,remaining:10,priority:3,deadline:'2026-11-21T16:59:00Z',notBefore:'2026-11-21T02:00:00Z',splittable:false,minBlock:10,dependsOn:[],state:'todo',category:'household',passiveAfter:{resource:'washer',minutes:90}},{id:'hang',minutes:15,remaining:15,priority:3,deadline:'2026-11-21T16:59:00Z',splittable:false,minBlock:15,dependsOn:['load'],state:'todo',category:'household'}];
 const result=schedule({profile,tasks,locked:[],now,weekStart:'2026-11-16'}),load=result.blocks.find(b=>b.taskId==='load')!,hang=result.blocks.find(b=>b.taskId==='hang')!;expect(Date.parse(hang.start)).toBeGreaterThanOrEqual(Date.parse(load.end)+90*60000);expect(result.blocks.reduce((n,b)=>n+(Date.parse(b.end)-Date.parse(b.start))/60000,0)).toBe(25);
});
it('два процесса одной духовки не пересекаются, после ручного завершения цикла ожидание сохраняется',()=>{
 const base:Task={id:'a',minutes:10,remaining:10,priority:3,deadline:null,notBefore:'2026-11-22T06:00:00Z',splittable:false,minBlock:10,dependsOn:[],state:'todo',category:'cooking',passiveAfter:{resource:'oven',minutes:50}},tasks=[base,{...base,id:'b'}];
 const result=schedule({profile,tasks,locked:[],now,weekStart:'2026-11-16'}),blocks=result.blocks.filter(b=>['a','b'].includes(b.taskId));expect(blocks).toHaveLength(2);expect(Date.parse(blocks[1].start)).toBeGreaterThanOrEqual(Date.parse(blocks[0].end)+50*60000);
 const result2=schedule({profile,tasks:[{...base,state:'done',remaining:0,completedAt:'2026-11-22T06:10:00Z'},{...base,id:'after',dependsOn:['a'],passiveAfter:undefined}],locked:[],now:'2026-11-22T06:20:00Z',weekStart:'2026-11-16'});expect(Date.parse(result2.blocks.find(b=>b.taskId==='after')!.start)).toBeGreaterThanOrEqual(Date.parse('2026-11-22T07:00:00Z'));
});
it('домашние задачи не занимают непрерывный субботний отдых и meal-подготовка не создаёт второй обед',()=>{
 const entities=applyMenu([],profile,buildMenu(week),equipment,now),plan=readPlan(entities)!;const rest=plan.result.protected.find(p=>p.kind==='rest'&&p.date==='2026-11-21')!;expect((Date.parse(rest.end)-Date.parse(rest.start))/60000).toBe(180);expect(plan.result.blocks.every(b=>Date.parse(b.end)<=Date.parse(rest.start)||Date.parse(b.start)>=Date.parse(rest.end))).toBe(true);
 const mealPlan=readPlan(preparePlan(entities,profile,now,week))!;expect(mealPlan.result.protected.filter(p=>p.kind==='lunch'&&p.date==='2026-11-23')).toHaveLength(1);expect(mealPlan.result.blocks.some(b=>object(entities.find(e=>e.id===b.taskId)?.data||null).routineRef==='lunch:2026-11-23')).toBe(true);expect(mealPlan.result.conflicts.filter(c=>c.reason==='overlap')).toEqual([]);
});
it('повтор применения меню не дублирует задачи; замена не возрождает удалённые/закрытые факты при Undo',()=>{
 let entities=applyMenu([],profile,buildMenu(week),equipment,now);const count=entities.filter(e=>e.kind==='task'&&!e.deleted).length;entities=merge(entities,applyMenu(entities,profile,buildMenu(week),equipment,now));expect(entities.filter(e=>e.kind==='task'&&!e.deleted)).toHaveLength(count);
 const old=entities.find(e=>e.kind==='task'&&object(e.data).recipeId==='chicken')!,closed=prepareProgress(entities,old.id,Number(object(old.data).minutes),0,now);entities=merge(entities,closed);
 let menu=readMealState(entities,week).menu!;for(const meal of menu.meals.filter(m=>m.recipeId==='chicken'))menu=replaceMeal(menu,meal.id,'lentils');entities=merge(entities,applyMenu(entities,profile,menu,equipment,now));expect(object(entities.find(e=>e.id===old.id)!.data).actualMinutes).toBeGreaterThan(0);
 entities=merge(entities,prepareUndo(entities,profile,now));expect(readPlan(entities)!.result.blocks.filter(b=>object(entities.find(e=>e.id===b.taskId)?.data||null).blockedReason==='not-applicable'&&Date.parse(b.start)>Date.parse(now))).toEqual([]);
});

it('факт приготовления расходует сырые запасы один раз, а замена сохраняет приготовленную партию',()=>{
 let entities=applyMenu([],profile,buildMenu(week),equipment,now);let state=readMealState(entities,week),batch=state.prep.batches.find(b=>b.recipeId==='chicken')!;
 expect(()=>confirmBatch(entities,profile,week,batch.id,'2026-11-22T08:00:00Z',20,true,'2026-11-22T09:00:00Z')).toThrow('stock_missing');
 entities.push({id:'meal-stock:'+week,kind:'meal-stock',revision:0,deleted:false,data:{items:state.groceries.items.map(i=>({foodId:i.foodId,amount:i.required,unit:i.unit}))}});
 entities=merge(entities,confirmBatch(entities,profile,week,batch.id,'2026-11-22T08:00:00Z',20,true,'2026-11-22T09:00:00Z'));state=readMealState(entities,week);expect(state.groceries.items.find(i=>i.foodId==='chicken')?.required||0).toBe(0);
 const once=JSON.stringify(state.stock);entities=merge(entities,confirmBatch(entities,profile,week,batch.id,'2026-11-22T08:00:00Z',20,true,'2026-11-22T09:00:00Z'));expect(JSON.stringify(readMealState(entities,week).stock)).toBe(once);
 const meal=state.menu!.meals.find(m=>m.recipeId==='chicken')!;entities=merge(entities,applyMenu(entities,profile,replaceMeal(state.menu!,meal.id,'lentils'),equipment,'2026-11-22T09:00:00Z'));expect(readMealState(entities,week).prepared.some(b=>b.batchId===batch.id)).toBe(true);expect(object(entities.find(e=>e.id.includes(batch.id+':cook'))!.data).actualMinutes).toBe(20);
});

it('ручной перенос не обходит notBefore, а Undo уважает новое ограничение даты',()=>{
 const id='house',t:Entity={id,kind:'task',revision:0,deleted:false,data:{title:'Дело',minutes:20,remaining:20,priority:1,deadline:'2026-11-21T16:59:00Z',notBefore:'2026-11-21T02:00:00Z',splittable:false,minBlock:20,dependsOn:[],state:'todo',category:'household'}};
 let rows=merge([t],preparePlan([t],profile,now));const b=readPlan(rows)!.result.blocks.find(b=>b.taskId===id)!;expect(()=>prepareMove(rows,profile,b.id,'2026-11-20T02:00:00Z',now)).toThrow();
 const next={...t,data:{...object(t.data),notBefore:'2026-11-21T12:00:00Z'}};rows=merge(rows,[next]);rows=merge(rows,preparePlan(rows,profile,now));rows=merge(rows,prepareUndo(rows,profile,now));expect(readPlan(rows)!.result.blocks.every(b=>b.taskId!==id||Date.parse(b.start)>=Date.parse('2026-11-21T12:00:00Z'))).toBe(true);
});
it('база с несуществующим периодом или отсутствующей ценой нужной покупки не считается проверенной',()=>{
 const r={...catalog.recipes[0],id:'one',ingredients:[{foodId:'salt',amount:10,unit:'g',form:'raw'}]} as Recipe,menu=simple([r],['one']);
 const prices:PriceBasis={...catalog.prices,entries:{salt:{amount:1000,unit:'g',rub:40,source:'https://example.org/data',period:'2026-99',scope:'Россия'}}};expect(buildGroceries(menu,[],prices).basisVerified).toBe(false);
 const owned=buildGroceries(menu,[{foodId:'salt',amount:1,unit:'kg'}],{...prices,entries:{}});expect(owned.estimateRub).toBe(0);
});

it('порционирование свежих будничных партий происходит после техники и входит в дневную оценку',()=>{
 const menu=buildMenu(week),prep=planPrep(menu,equipment),batch=prep.batches.find(b=>b.date==='2026-11-25'&&b.recipeId==='beans')!,pack=prep.blocks.find(b=>b.batchId===batch.id&&b.type==='pack');expect(pack).toBeDefined();expect(pack!.dependsOn).toContain(batch.id+':cook');const active=prep.blocks.filter(b=>b.batchId===batch.id).reduce((n,b)=>n+b.activeMinutes,0);expect(active).toBe(batch.activeMinutes);
});

function withStock(){const rows=applyMenu([],profile,buildMenu(week),equipment,now),state=readMealState(rows,week);rows.push({id:'meal-stock:'+week,kind:'meal-stock',revision:0,deleted:false,data:{items:state.groceries.items.map(i=>({foodId:i.foodId,amount:i.required*3,unit:i.unit}))}});return rows;}
it('ревью1: просроченная партия не разрешает разогрев, новая партия сохраняет прошлый факт и получает свои задачи',()=>{
 let rows=withStock(),batch=readMealState(rows,week).prep.batches.find(b=>b.recipeId==='chicken')!,at='2026-11-20T06:00:00Z',clock='2026-11-20T07:00:00Z';
 rows=merge(rows,confirmBatch(rows,profile,week,batch.id,at,20,true,clock));
 expect(deriveReminders(rows,profile).filter(r=>r.title.includes('Разогреть')&&r.title.includes('Курица'))).toEqual([]);
 expect(readPlan(rows)!.result.blocks.filter(b=>b.taskId.includes('serve:2026-11-23:lunch'))).toEqual([]);
 rows=merge(rows,redoBatch(rows,profile,week,batch.id,clock));const state=readMealState(rows,week),next=state.prep.batches.find(b=>b.recipeId==='chicken')!;expect(next.id).not.toBe(batch.id);expect(state.prepared.some(b=>b.batchId===batch.id)).toBe(true);
 const cook=rows.find(e=>e.id==='meal:'+week+':'+next.id+':cook')!;expect(object(cook.data).state).toBe('todo');expect(readPlan(rows)!.result.blocks.some(b=>b.taskId===cook.id)).toBe(true);
 rows=merge(rows,confirmBatch(rows,profile,week,next.id,'2026-11-22T08:00:00Z',20,true,'2026-11-22T09:00:00Z'));expect(readMealState(rows,week).prepared).toHaveLength(2);
});
it('ревью1: исправление фактической даты обновляет готовность и не удваивает фактические минуты',()=>{
 let rows=withStock(),batch=readMealState(rows,week).prep.batches.find(b=>b.recipeId==='chicken')!;rows=merge(rows,confirmBatch(rows,profile,week,batch.id,'2026-11-22T08:00:00Z',20,true,'2026-11-22T09:00:00Z'));
 rows=merge(rows,confirmBatch(rows,profile,week,batch.id,'2026-11-20T06:00:00Z',20,true,'2026-11-22T09:01:00Z'));
 expect(object(rows.find(e=>e.id==='meal:'+week+':'+batch.id+':cook')!.data).readyAt).toBe('2026-11-20T06:00:00Z');expect(object(rows.find(e=>e.id==='meal:'+week+':'+batch.id+':cook')!.data).actualMinutes).toBe(20);expect(deriveReminders(rows,profile).filter(r=>r.title.includes('Разогреть')&&r.title.includes('Курица'))).toEqual([]);
});
it('ревью2: перенос на разморозку учитывается в среду32минуты, превышение2 не планируется скрыто',()=>{
 let menu=buildMenu(week);menu=replaceMeal(menu,'2026-11-26:lunch','chicken');const gear={...equipment,freezerContainers:1},prep=planPrep(menu,gear);expect(prep.dailyMinutes['2026-11-25']).toBe(32);expect(prep.dailyExcess['2026-11-25']).toBe(2);
 const rows=applyMenu([],profile,menu,gear,now),tasks=rows.filter(e=>e.kind==='task'&&object(e.data).mealDate==='2026-11-25');expect(tasks.every(e=>object(e.data).blockedReason==='cooking-limit')).toBe(true);
});
it('ревью3: Undo снимает условные разогревы без приготовления, сохраняет окна еды и отменяет напоминания',()=>{
 let rows=applyMenu([],profile,buildMenu(week),equipment,now),before=readPlan(rows)!.result.protected.filter(p=>['breakfast','lunch','dinner'].includes(p.kind));rows=merge(rows,prepareUndo(rows,profile,now));
 expect(readPlan(rows)!.result.blocks.filter(b=>object(rows.find(e=>e.id===b.taskId)!.data).category==='cooking'&&object(rows.find(e=>e.id===b.taskId)!.data).routineRef)).toEqual([]);expect(readPlan(rows)!.result.protected.filter(p=>['breakfast','lunch','dinner'].includes(p.kind))).toEqual(before);
 expect(deriveReminders(rows,profile).filter(r=>r.title.includes('Разогреть'))).toEqual([]);
});
it('ревью4: удалённая уборка и завершённая будущая загрузка не сохраняют чужую неделю',()=>{
 let rows=applyMenu([],profile,buildMenu(week),equipment,now);rows=merge(rows,preparePlan(rows,profile,now,week));const cleaning=rows.find(e=>object(e.data).tag==='cleaning')!,load=rows.find(e=>object(e.data).tag==='laundry-load')!;
 const previous=readPlan(rows)!;for(const b of previous.result.blocks)if(b.taskId===cleaning.id)b.locked=true;rows=merge(rows,[{...rows.find(e=>e.id==='active-plan')!,data:JSON.parse(JSON.stringify(previous))}]);
 rows=merge(rows,[{...cleaning,deleted:true},{...load,data:{...object(load.data),state:'done',remaining:0,completedAt:now}}]);rows=merge(rows,preparePlan(rows,profile,now,week));const plan=readPlan(rows)!;
 expect(plan.result.blocks.filter(b=>[cleaning.id,load.id].includes(b.taskId))).toEqual([]);expect(plan.result.conflicts.filter(c=>c.reason==='fixed-exceeds-remaining')).toEqual([]);
});
it('ревью4: действующий машинный цикл держит технику после снятия устаревшего будущего блока',()=>{
 const base:Task={id:'finished',minutes:10,remaining:0,priority:3,deadline:null,splittable:false,minBlock:10,dependsOn:[],state:'done',category:'household',completedAt:'2026-11-21T02:00:00Z',passiveAfter:{resource:'washer',minutes:90}};
 const result=schedule({profile,tasks:[base,{...base,id:'another',state:'todo',remaining:10,completedAt:undefined}],locked:[],now:'2026-11-21T02:10:00Z',weekStart:'2026-11-16'});expect(Date.parse(result.blocks.find(b=>b.taskId==='another')!.start)).toBeGreaterThanOrEqual(Date.parse('2026-11-21T03:30:00Z'));
});

it('новое меню предварительное, пока не подтверждены ограничения второго человека',()=>{
 const menu=buildMenu(week);expect(menu.restrictionsConfirmed).toBe(false);expect(planPrep(menu,equipment).issues).toContain('Ограничения второго человека не подтверждены; меню предварительное.');
});
