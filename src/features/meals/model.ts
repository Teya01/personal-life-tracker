import type {Entity,Profile,Task,Json} from '../../domain/contracts';
import {object,preparePlan,prepareProgress,readPlan,compactPlan} from '../planner/persistence';
import {addDays,epoch,iso,localToInstant,weekday,weekOf} from '../planner/time';
import {catalog,leaves,validateMenu,type Menu,type Meal,type PriceBasis} from './menu';
import {buildGroceries,normalize,type StockItem} from './shopping';
import {planPrep,type Equipment,mealInstant} from './prep';
import {householdTasks,mealRow} from './household';
export const defaultEquipment:Equipment={available:['hob','oven','microwave'],freezerContainers:null,prepStart:'13:00',cycleMinutes:90,dryMinutes:480};
const merge=(a:Entity[],b:Entity[])=>[...new Map([...a,...b].map(e=>[e.id,e])).values()];
export type PreparedBatch={batchId:string;run?:number;week:string;recipeId:string;recipe:Menu['recipes'][number];mealIds:string[];frozenMeals:string[];servings:number;preparedAt:string;actualMinutes:number;storageConfirmed:boolean};
export function storedMealValid(menu:Menu,meal:Meal,batch:PreparedBatch){
 const at=epoch(mealInstant(meal));return batch.storageConfirmed&&batch.recipeId===meal.recipeId&&batch.mealIds.includes(meal.id)&&(batch.run||0)===(menu.batchRuns?.[meal.id]?.run||0)&&epoch(batch.preparedAt)<=at&&(batch.frozenMeals.includes(meal.id)||at<=epoch(batch.preparedAt)+batch.recipe.fridgeHours*3600000);
}
export function unpreparedMenu(menu:Menu,prepared:PreparedBatch[]):Menu{
 return {...menu,meals:menu.meals.filter(m=>!prepared.some(b=>storedMealValid(menu,m,b)))};
}
export function readMealState(entities:Entity[],week:string){
 const saved=entities.find(e=>e.id==='menu:'+week&&!e.deleted),data=object(saved?.data||{}),menu=(data.menu||null) as unknown as Menu|null,equipment=(data.equipment||defaultEquipment) as unknown as Equipment,prices=(data.prices||catalog.prices) as unknown as PriceBasis;
 const opening=entities.find(e=>e.id==='meal-stock:'+week&&!e.deleted),home=(object(opening?.data||{}).items||[]) as unknown as StockItem[];
 const receipts=entities.filter(e=>e.kind==='grocery-purchase'&&!e.deleted&&object(e.data).week===week);
 const prepared=entities.filter(e=>e.kind==='prepared-batch'&&!e.deleted&&object(e.data).week===week).map(e=>object(e.data) as unknown as PreparedBatch),used=new Map<string,number>();
 for(const batch of prepared)for(const i of leaves(batch.recipe.ingredients)){const q=normalize(i.amount*batch.servings/batch.recipe.servings,i.unit);used.set(i.foodId,(used.get(i.foodId)||0)+q.amount);}
 const stock=[...home,...receipts.map(e=>object(e.data) as unknown as StockItem)].map(i=>{const q=normalize(i.amount,i.unit),take=Math.min(q.amount,used.get(i.foodId)||0);used.set(i.foodId,Math.max(0,(used.get(i.foodId)||0)-take));return {...i,amount:q.amount-take,unit:q.unit as StockItem['unit']};});
 const uncooked=menu?unpreparedMenu(menu,prepared):null;
 return {menu,equipment,prices,home,receipts,stock,prepared,groceries:uncooked?buildGroceries(uncooked,stock,prices):{items:[],estimateRub:null,spentRub:0,remainingRub:0,overRub:null,basisVerified:false,unknownPrices:[],checkoutVerified:false as const},prep:menu?planPrep(menu,equipment):{batches:[],blocks:[],dailyMinutes:{},dailyExcess:{},frozenContainers:0,elapsedMinutes:0,excessMinutes:0,issues:[]}};
}
export function purchaseChanges(entities:Entity[],week:string,foodId:string,bought:boolean):Entity[]{
 const state=readMealState(entities,week),item=state.groceries.items.find(i=>i.foodId===foodId),id='grocery-purchase:'+week+':'+foodId,previous=entities.find(e=>e.id===id),old=object(previous?.data||{});if(!item)throw Error('purchase_item');
 return [mealRow(id,'grocery-purchase',{week,foodId,origin:'purchase',unit:item.unit,amount:bought?Number(old.amount||0)+item.buyAmount:0,costRub:bought?Number(old.costRub||0)+item.estimateRub:0},previous?.revision)];
}
export function applyMenu(entities:Entity[],profile:Profile,menu:Menu,equipment:Equipment,now:string,prices?:PriceBasis):Entity[]{
 validateMenu(menu);const existing=readMealState(entities,menu.weekStart),basis=prices||existing.prices,prep=planPrep(menu,equipment),week=menu.weekStart,sunday=addDays(week,-1),saturday=addDays(week,-2),changes:Entity[]=[];
 const end=iso(epoch(localToInstant(sunday,equipment.prepStart,profile.timezone))+180*60000),sessionEnd=new Intl.DateTimeFormat('sv-SE',{timeZone:profile.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(end));if(sessionEnd<=equipment.prepStart)throw Error('prep_midnight');
 const menuId='menu:'+week;changes.push(mealRow(menuId,'meal-menu',{menu,equipment,prices:basis},entities.find(e=>e.id===menuId)?.revision));
 const tasks:Entity[]=householdTasks(week,profile,equipment),shopping='household:'+week+':shopping';
 const task=(id:string,title:string,minutes:number,date:string,more:Record<string,unknown>={})=>mealRow(id,'task',{id,title,minutes,remaining:minutes,priority:3,deadline:localToInstant(date,'23:59',profile.timezone),notBefore:localToInstant(date,'09:00',profile.timezone),splittable:false,minBlock:minutes,dependsOn:[],state:'todo',category:'cooking',mealDate:date,balanceAreaId:'health',menuWeek:week,...more});
 const actionId=(id:string)=>'meal:'+week+':'+id;
 for(const block of prep.blocks){
  const batch=prep.batches.find(b=>b.id===block.batchId),recipe=menu.recipes.find(r=>r.id===batch?.recipeId),first=menu.meals.find(m=>m.id===batch?.mealIds[0]),isSunday=block.date===sunday,id=actionId(block.id);
  const before=first?first.slot==='breakfast'?'breakfast:'+first.date:'lunch:'+first.date:undefined;
  tasks.push(task(id,block.type==='clean'?'Убрать кухню после заготовок':block.type==='pack'?`Порционировать и подписать · ${recipe!.name}`:`Приготовить · ${recipe!.name}`,block.activeMinutes,block.date,{batchId:batch?.id||null,recipeId:recipe?.id||null,tag:'meal-'+block.type,dependsOn:block.dependsOn.length?block.dependsOn.map(actionId):[shopping],...(isSunday?{notBefore:localToInstant(sunday,equipment.prepStart,profile.timezone),deadline:end,desiredWindow:{date:sunday,start:equipment.prepStart,end:sessionEnd}}:{beforeRoutine:before,desiredWindow:{date:block.date,start:'09:00',end:'13:00'}}),...(block.passiveMinutes?{passiveAfter:{resource:block.resource,minutes:block.passiveMinutes}}:{}),...(batch?.notBefore?{notBefore:iso(Math.max(epoch(batch.notBefore),epoch(localToInstant(block.date,isSunday?equipment.prepStart:'09:00',profile.timezone))))}:{}),...(block.type==='pack'?{readyWithinMinutes:120}:{}),...(prep.excessMinutes&&isSunday?{blockedReason:'prep-limit'}:{})}));
 }
 for(const m of menu.meals){
  const batch=prep.batches.find(b=>b.mealIds.includes(m.id))!,recipe=menu.recipes.find(r=>r.id===m.recipeId)!,frozen=batch.frozenMeals.includes(m.id),pack=actionId(batch.id+':pack'),suffix=batch.run?':r'+batch.run:'',actual=existing.prepared.find(b=>b.batchId===batch.id),storageBlocked=actual&&!storedMealValid(menu,m,actual)?{blockedReason:'storage-review'}:{};let dependency=pack;
  if(frozen){const id=actionId('thaw:'+m.id+suffix),date=addDays(m.date,-1);tasks.push(task(id,'Переложить в холодильник для размораживания · '+recipe.name,2,date,{batchId:batch.id,mealId:m.id,tag:'meal-thaw',recipeId:recipe.id,...storageBlocked,dependsOn:[pack],deadline:iso(epoch(mealInstant(m,profile.timezone))-1440*60000),passiveAfter:{resource:'thaw:'+m.id,minutes:1440}}));dependency=id;}
  if(!(m.slot==='breakfast'&&batch.date===m.date&&batch.mealIds[0]===m.id)){
   tasks.push(task(actionId('serve:'+m.id+suffix),'Разогреть порцию · '+recipe.name,2,m.date,{batchId:batch.id,mealId:m.id,tag:'meal-serve',recipeId:recipe.id,...storageBlocked,dependsOn:[dependency],...(m.slot==='breakfast'?{beforeRoutine:'breakfast:'+m.date,desiredWindow:{date:m.date,start:'09:00',end:'13:00'}}:{routineRef:(m.slot==='lunch'?'lunch:':'dinner:')+m.date}),passiveAfter:{resource:'microwave',minutes:10}}));
  }
  changes.push(mealRow(actionId('meal:'+m.id),'meal',{...m,week,routineRef:m.slot+':'+m.date,batchId:batch.id}));
  if(m.slot==='lunch'&&weekday(m.date)>5)changes.push(mealRow(actionId('lunch:'+m.date),'routine-reservation',{id:'lunch:'+m.date,date:m.date,kind:'lunch',label:'Обед · меню',start:localToInstant(m.date,'14:00',profile.timezone),end:localToInstant(m.date,'15:00',profile.timezone)}));
 }
 const wanted=new Set(tasks.map(e=>e.id));
 for(const old of entities.filter(e=>e.kind==='task'&&!e.deleted&&object(e.data).menuWeek===week&&!wanted.has(e.id))){const d=object(old.data);if(!['done','submitted'].includes(String(d.state)))changes.push({...old,data:{...d,blockedReason:'not-applicable'}});}
 for(const next of tasks){const nextData=object(next.data),date=String(nextData.mealDate||'');if(date&&weekday(date)<=5&&Number(prep.dailyExcess[date])>0)next.data={...nextData,blockedReason:'cooking-limit'};const previous=entities.find(e=>e.id===next.id);if(previous){if(previous.deleted||['done','submitted'].includes(String(object(previous.data).state))){continue;}changes.push({...next,revision:previous.revision,data:{...object(next.data),actualMinutes:Number(object(previous.data).actualMinutes)||0,remaining:object(previous.data).state==='doing'?object(previous.data).remaining:object(next.data).remaining,state:object(previous.data).state==='doing'?'doing':'todo'}});}else changes.push(next);}
 let all=merge(entities,changes);const current=weekOf(now,profile.timezone),weeks=[weekOf(localToInstant(saturday,'12:00',profile.timezone),profile.timezone),week];
 const selections=[...new Set(weeks)];if(selections.at(-1)!==current)selections.push(current);
 const snapshots=new Map<string,Entity[]>(),original=readPlan(entities);
 for(const selected of selections){const calculated=preparePlan(all,profile,now,selected,'meals',{activity:selected===current});changes.push(...calculated.filter(e=>e.kind!=='plan'&&e.kind!=='plan-history'));all=merge(all,calculated);snapshots.set(selected,calculated);}
 // Keep one next snapshot for other weeks, and one atomic before/after history for the visible week.
 // Persisting every internal before/after pair duplicated the calendar and exceeded the HTTP body limit.
 for(const [selected,calculated] of snapshots){const history=calculated.find(e=>e.kind==='plan-history')!;if(selected===current){changes.push(calculated.find(e=>e.id==='active-plan')!,{...history,data:{...object(history.data),previous:compactPlan(original,entities) as unknown as Json,affectedWeeks:selections,previousBlocks:(original?.result.blocks||[]).filter(b=>selections.includes(weekOf(b.start,profile.timezone)))}});}else changes.push({...history,data:{...object(history.data),previous:null}});}
 // Stable IDs and one atomic mutation keep old purchases/facts while replacing only future derived tasks.
 return [...new Map(changes.map(e=>[e.id,e])).values()];
}

export function confirmBatch(entities:Entity[],profile:Profile,week:string,batchId:string,preparedAt:string,actualMinutes:number,storageConfirmed:boolean,now:string):Entity[]{
 if(!storageConfirmed||epoch(preparedAt)>epoch(now)||!Number.isSafeInteger(actualMinutes)||actualMinutes<0||actualMinutes>1440)throw Error('batch_confirmation');
 const state=readMealState(entities,week),batch=state.prep.batches.find(b=>b.id===batchId),id='prepared:'+week+':'+batchId,prior=entities.find(e=>e.id===id&&!e.deleted);if(!batch||!state.menu)throw Error('batch_missing');
 if(prior){
  const changes:Entity[]=[{...prior,data:{...object(prior.data),preparedAt}}];
  for(const step of ['cook','pack']){const t=entities.find(e=>e.id==='meal:'+week+':'+batch.id+':'+step&&!e.deleted);if(t)changes.push({...t,data:{...object(t.data),readyAt:preparedAt}});}
  return merge(changes,applyMenu(merge(entities,changes),profile,state.menu,state.equipment,now,state.prices));
 }
 const recipe=state.menu.recipes.find(r=>r.id===batch.recipeId)!,available=new Map<string,number>(),need=new Map<string,number>();
 for(const i of state.stock)available.set(i.foodId,(available.get(i.foodId)||0)+normalize(i.amount,i.unit).amount);
 for(const i of leaves(recipe.ingredients))need.set(i.foodId,(need.get(i.foodId)||0)+normalize(i.amount*batch.servings/recipe.servings,i.unit).amount);
 for(const [food,amount] of need)if((available.get(food)||0)<amount-1e-7)throw Error('stock_missing');
 const record=mealRow(id,'prepared-batch',{batchId,run:batch.run,week,recipeId:recipe.id,recipe,mealIds:batch.mealIds,frozenMeals:batch.frozenMeals,servings:batch.servings,preparedAt,actualMinutes,storageConfirmed});
 let all=merge(entities,[record]);const changes:Entity[]=[record];
 for(const [step,minutes] of [['cook',actualMinutes],['pack',0]] as const){const taskId='meal:'+week+':'+batch.id+':'+step,task=all.find(e=>e.id===taskId&&!e.deleted);if(!task)continue;const progress=prepareProgress(all,taskId,minutes,0,now);const updated=progress.map(e=>e.id===taskId?{...e,data:{...object(e.data),readyAt:preparedAt}}:e);all=merge(all,updated);changes.push(...updated);}
 return merge(changes,applyMenu(all,profile,state.menu,state.equipment,now,state.prices));
}
export function redoBatch(entities:Entity[],profile:Profile,week:string,batchId:string,now:string){
 const state=readMealState(entities,week),batch=state.prep.batches.find(b=>b.id===batchId);if(!state.menu||!batch||!state.prepared.some(b=>b.batchId===batchId))throw Error('batch_missing');
 const batchRuns={...state.menu.batchRuns};for(const id of batch.mealIds)batchRuns[id]={run:batch.run+1,notBefore:now};
 return applyMenu(entities,profile,{...state.menu,batchRuns},state.equipment,now,state.prices);
}
