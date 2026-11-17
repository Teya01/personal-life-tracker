import {addDays,dateAt,epoch,localToInstant} from '../planner/time';
import {checkRecipe,type Menu,type Meal} from './menu';
export type Equipment={available:string[];freezerContainers:number|null;prepStart:string;cycleMinutes:number;dryMinutes:number};
export type Batch={id:string;run:number;notBefore:string|null;recipeId:string;mealIds:string[];servings:number;storage:'fridge'|'freezer'|'mixed'|'fresh';plannedReadyAt:string;lastMealAt:string;fridgeHours:number;date:string;activeMinutes:number;passiveMinutes:number;resource:string|null;frozenMeals:string[];thawDates:string[]};
export type PrepBlock={id:string;batchId?:string;type:'cook'|'pack'|'clean';activeMinutes:number;passiveMinutes:number;resource:string|null;dependsOn:string[];date:string};
export type PrepResult={batches:Batch[];blocks:PrepBlock[];dailyMinutes:Record<string,number>;dailyExcess:Record<string,number>;frozenContainers:number;elapsedMinutes:number;excessMinutes:number;issues:string[]};
export const mealInstant=(m:Meal,zone='Asia/Novosibirsk')=>localToInstant(m.date,m.slot==='breakfast'?'09:30':m.slot==='lunch'?'14:00':'20:00',zone);
export function planPrep(menu:Menu,equipment:Equipment):PrepResult{
 if(equipment.freezerContainers!==null&&(!Number.isSafeInteger(equipment.freezerContainers)||equipment.freezerContainers<0||equipment.freezerContainers>42)||!Number.isSafeInteger(equipment.cycleMinutes)||equipment.cycleMinutes<1||equipment.cycleMinutes>1440||!Number.isSafeInteger(equipment.dryMinutes)||equipment.dryMinutes<1||equipment.dryMinutes>2880)throw Error('equipment');
 const sunday=addDays(menu.weekStart,-1),start=localToInstant(sunday,equipment.prepStart,'Asia/Novosibirsk'),issues:string[]=[],batches:Batch[]=[],blocks:PrepBlock[]=[],dailyMinutes:Record<string,number>={};let frozenContainers=0;
 for(const recipe of menu.recipes){
  const meals=menu.meals.filter(m=>m.recipeId===recipe.id).sort((a,b)=>epoch(mealInstant(a))-epoch(mealInstant(b)));
  if(!meals.length)continue;issues.push(...checkRecipe(recipe,equipment.available));
  let pending=[...meals];
  while(pending.length){
   const first=pending[0],override=menu.batchRuns?.[first.id],run=override?.run||0,max=Math.max(1,Math.min(3,recipe.maxBatchMeals)),isPrep=recipe.freezable&&batches.filter(b=>b.recipeId===recipe.id&&b.date===sunday).length===0&&first.date<=addDays(menu.weekStart,1)&&(!override||dateAt(override.notBefore,'Asia/Novosibirsk')<=sunday);
   const baseDate=isPrep?sunday:first.date,date=override&&dateAt(override.notBefore,'Asia/Novosibirsk')>baseDate?dateAt(override.notBefore,'Asia/Novosibirsk'):baseDate,ready=localToInstant(date,isPrep?equipment.prepStart:'09:00','Asia/Novosibirsk');
   const chosen:Meal[]=[],frozenMeals:string[]=[];
   for(const m of pending){
    if(chosen.length>=max)break;if((menu.batchRuns?.[m.id]?.run||0)!==run||menu.batchRuns?.[m.id]?.notBefore!==override?.notBefore)continue;const age=(epoch(mealInstant(m))-epoch(ready))/3600000;
    if(age>recipe.fridgeHours){if(isPrep&&recipe.freezable&&frozenContainers<(equipment.freezerContainers||0)){frozenMeals.push(m.id);frozenContainers++;}else break;}
    chosen.push(m);
   }
   if(!chosen.length){chosen.push(first);issues.push('Нужно доготовить непосредственно перед едой: '+recipe.name);}
   pending=pending.filter(m=>!chosen.some(c=>c.id===m.id));
   const id='batch:'+date+':'+recipe.id+':'+chosen[0].id+(run?':r'+run:''),activeMinutes=recipe.activeMinutes+Math.max(0,chosen.length-1)*recipe.batchExtraMinutes;
   const batch:Batch={id,run,notBefore:override?.notBefore||null,recipeId:recipe.id,mealIds:chosen.map(m=>m.id),servings:chosen.reduce((n,m)=>n+m.servings,0),storage:frozenMeals.length?(frozenMeals.length===chosen.length?'freezer':'mixed'):isPrep?'fridge':'fresh',plannedReadyAt:ready,lastMealAt:mealInstant(chosen.at(-1)!),fridgeHours:recipe.fridgeHours,date,activeMinutes,passiveMinutes:recipe.passiveMinutes,resource:recipe.resource,frozenMeals,thawDates:frozenMeals.map(id=>addDays(chosen.find(m=>m.id===id)!.date,-1))};
   // Mixed batches expose fridge/frozen assignments per meal; the batch label summarizes whether any freezing is needed.
   batches.push(batch);blocks.push({id:id+':cook',batchId:id,type:'cook',activeMinutes:Math.max(1,activeMinutes-2),passiveMinutes:recipe.passiveMinutes,resource:recipe.resource,dependsOn:[],date});
   blocks.push({id:id+':pack',batchId:id,type:'pack',activeMinutes:isPrep?3+chosen.length:2,passiveMinutes:0,resource:null,dependsOn:[id+':cook'],date});
  }
 }
 const sundayCooks=blocks.filter(b=>b.date===sunday&&b.type==='cook');blocks.push({id:'kitchen-clean:'+sunday,type:'clean',activeMinutes:15,passiveMinutes:0,resource:null,dependsOn:blocks.filter(b=>b.date===sunday).map(b=>b.id),date:sunday});
 // Kitchen-only elapsed estimate, without calendar availability. The common scheduler places these same dependencies.
 let person=0;const ends=new Map<string,number>(),resources=new Map<string,number>();
 for(const b of blocks.filter(b=>b.date===sunday)){const begin=Math.max(person,...b.dependsOn.map(id=>ends.get(id)||0),b.resource?resources.get(b.resource)||0:0);person=begin+b.activeMinutes;ends.set(b.id,person+b.passiveMinutes);if(b.resource)resources.set(b.resource,person+b.passiveMinutes);}
 const elapsedMinutes=Math.max(person,...ends.values(),0);
 for(const m of menu.meals){const batch=batches.find(b=>b.mealIds.includes(m.id))!,first=batch.mealIds[0]===m.id&&batch.date===m.date;dailyMinutes[m.date]=(dailyMinutes[m.date]||0)+(first?batch.activeMinutes:0)+(m.slot==='breakfast'?(first?0:2):2);}
 for(const b of batches)if(b.date!==sunday&&!menu.meals.some(m=>m.id===b.mealIds[0]&&m.date===b.date))dailyMinutes[b.date]=(dailyMinutes[b.date]||0)+b.activeMinutes;
 for(const batch of batches)for(const date of batch.thawDates)dailyMinutes[date]=(dailyMinutes[date]||0)+2;
 const dailyExcess=Object.fromEntries(Object.entries(dailyMinutes).map(([d,m])=>[d,Math.max(0,m-30)]));
 if(!equipment.freezerContainers)issues.push('Объём морозилки не подтверждён: план использует холодильник и короткое доготовление.');
 if(!menu.restrictionsConfirmed)issues.push('Ограничения второго человека не подтверждены; меню предварительное.');
 if(sundayCooks.length===0)issues.push('Воскресных заготовок нет: выбери блюда для подготовки заранее.');
 return {batches,blocks,dailyMinutes,dailyExcess,frozenContainers,elapsedMinutes,excessMinutes:Math.max(0,elapsedMinutes-180),issues:[...new Set(issues)]};
}
