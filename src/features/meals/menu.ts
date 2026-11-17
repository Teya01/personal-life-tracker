import raw from '../../../content/recipes/catalog.json' with {type:'json'};
import {addDays,weekday} from '../planner/time';
export type Unit='g'|'kg'|'ml'|'l'|'pcs';
export type Ingredient={foodId:string;amount:number;unit:Unit;form:'raw'|'cooked';components?:Ingredient[]};
export type Recipe={id:string;name:string;slots:string[];servings:number;ingredients:Ingredient[];activeMinutes:number;passiveMinutes:number;batchExtraMinutes:number;maxBatchMeals:number;resource:string|null;equipment:string[];steps:string[];substitutions:string[];fridgeHours:number;freezable:boolean;storageSource:string;source:string;checkedAt:string;adaptation:string;video:string|null};
export type Meal={id:string;date:string;slot:'breakfast'|'lunch'|'dinner';recipeId:string;servings:number};
export type Menu={weekStart:string;meals:Meal[];recipes:Recipe[];budgetRub:number;restrictionsConfirmed:boolean;batchRuns?:Record<string,{run:number;notBefore:string}>};
export type Price={amount:number;unit:Unit;rub:number;source:string|null;period:string|null;scope:string};
export type PriceBasis={checkedAt:string;mode:string;label:string;reference:string;entries:Record<string,Price>};
export const catalog=raw as unknown as {version:number;checkedAt:string;storage:{url:string;fridgeHours:number;afterThawHours:number;notes:string};foods:{id:string;name:string;section:string;unit:Unit}[];prices:PriceBasis;recipes:Recipe[]};
export const leaves=(lines:Ingredient[]):Ingredient[]=>lines.flatMap(line=>line.components?.length?leaves(line.components):[line]);
export function checkRecipe(recipe:Recipe,equipment:string[]):string[]{
 const errors:string[]=[];const walk=(lines:Ingredient[])=>{for(const i of lines){if(['pumpkin','zucchini','тыква','кабачки','кабачок'].includes(i.foodId.toLowerCase()))errors.push('Запрещённый ингредиент: '+i.foodId);if(['apple','pear','peach','яблоко','груша','персик'].includes(i.foodId.toLowerCase())&&i.form!=='cooked')errors.push('Запрещённый сырой фрукт: '+i.foodId);if(!Number.isFinite(i.amount)||i.amount<0)errors.push('Количество ингредиента');if(i.components)walk(i.components);}};walk(recipe.ingredients);
 for(const item of recipe.equipment)if(!equipment.includes(item))errors.push('Недоступная техника: '+item);return errors;
}
export function buildMenu(weekStart:string):Menu{
 if(weekday(weekStart)!==1)throw Error('menu_monday');
 const rows=[['oats','chicken','lentils'],['oats','lentils','lentils'],['omelet','beans','beans'],['cottage','lentils','lentils'],['porridge','potato-eggs','potato-eggs'],['omelet','beans','beans'],['omelet','lentils','lentils']];
 return {weekStart,budgetRub:5000,restrictionsConfirmed:false,recipes:structuredClone(catalog.recipes),meals:rows.flatMap((r,day)=>r.map((recipeId,index)=>({id:addDays(weekStart,day)+':'+['breakfast','lunch','dinner'][index],date:addDays(weekStart,day),slot:['breakfast','lunch','dinner'][index] as Meal['slot'],recipeId,servings:2})))};
}
export function validateMenu(menu:Menu){
 if(menu.meals.length!==21||menu.meals.some(m=>m.servings!==2)||new Set(menu.meals.map(m=>m.date+':'+m.slot)).size!==21||weekday(menu.weekStart)!==1||!Number.isFinite(menu.budgetRub)||menu.budgetRub<0)throw Error('menu_incomplete');
 for(let d=0;d<7;d++)for(const slot of ['breakfast','lunch','dinner'])if(!menu.meals.some(m=>m.date===addDays(menu.weekStart,d)&&m.slot===slot))throw Error('menu_incomplete');
 for(const m of menu.meals){const r=menu.recipes.find(r=>r.id===m.recipeId);if(!r||!r.slots.includes(m.slot)||checkRecipe(r,['hob','oven','microwave']).length)throw Error('recipe_invalid');}
}
export function replaceMeal(menu:Menu,id:string,recipeId:string):Menu{
 const recipe=menu.recipes.find(r=>r.id===recipeId)||catalog.recipes.find(r=>r.id===recipeId),meal=menu.meals.find(m=>m.id===id);if(!meal||!recipe||!recipe.slots.includes(meal.slot)||checkRecipe(recipe,['hob','oven','microwave']).length)throw Error('recipe_invalid');
 return {...menu,recipes:[...new Map([...menu.recipes,recipe].map(r=>[r.id,r])).values()],meals:menu.meals.map(m=>m.id===id?{...m,recipeId}:m)};
}
