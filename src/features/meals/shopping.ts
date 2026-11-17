import {Temporal} from '@js-temporal/polyfill';
import {catalog,leaves,type Menu,type Unit,type Price,type PriceBasis} from './menu';
export type StockItem={foodId:string;amount:number;unit:Unit;origin?:'home'|'purchase';costRub?:number};
export const normalize=(amount:number,unit:Unit)=>{if(!Number.isFinite(amount)||amount<0)throw Error('quantity');return {amount:amount*(unit==='kg'||unit==='l'?1000:1),unit:unit==='kg'?'g':unit==='l'?'ml':unit};};
export type GroceryItem={foodId:string;name:string;section:string;unit:string;required:number;available:number;need:number;buyAmount:number;packages:number;packAmount:number;packRub:number;estimateRub:number;surplus:number};
export type GroceryResult={items:GroceryItem[];estimateRub:number|null;spentRub:number;remainingRub:number;overRub:number|null;basisVerified:boolean;unknownPrices:string[];checkoutVerified:false};
function verifiedPrice(price:Price|undefined,basis:PriceBasis){
 try{if(!price?.period||!price.source||!price.scope)return false;const source=new URL(price.source),period=Temporal.PlainDate.from(price.period.length===7?price.period+'-01':price.period).toString();return source.protocol==='https:'&&!source.username&&!source.password&&period<=basis.checkedAt.slice(0,10)&&Number.isFinite(Date.parse(basis.checkedAt));}catch{return false;}
}
export function buildGroceries(menu:Menu,stock:StockItem[],prices:PriceBasis):GroceryResult{
 const required=new Map<string,{amount:number;unit:string}>(),available=new Map<string,{amount:number;unit:string}>();let spentRub=0;
 for(const m of menu.meals){const recipe=menu.recipes.find(r=>r.id===m.recipeId);if(!recipe)throw Error('recipe_missing');for(const i of leaves(recipe.ingredients)){const q=normalize(i.amount*m.servings/recipe.servings,i.unit),previous=required.get(i.foodId);if(previous&&previous.unit!==q.unit)throw Error('incompatible_units');required.set(i.foodId,{...q,amount:q.amount+(previous?.amount||0)});}}
 for(const item of stock){const q=normalize(item.amount,item.unit),previous=available.get(item.foodId);if(previous&&previous.unit!==q.unit||required.has(item.foodId)&&required.get(item.foodId)!.unit!==q.unit)throw Error('incompatible_units');available.set(item.foodId,{...q,amount:q.amount+(previous?.amount||0)});if(item.origin==='purchase'){if(!Number.isFinite(item.costRub)||Number(item.costRub)<0)throw Error('purchase_cost');spentRub+=Number(item.costRub);}}
 let basisVerified=true;const unknownPrices:string[]=[];
 const items=[...new Set([...required.keys(),...available.keys()])].map(foodId=>{
  const wanted=required.get(foodId),owned=available.get(foodId),price=prices.entries[foodId],food=catalog.foods.find(f=>f.id===foodId);const need=Math.max(0,(wanted?.amount||0)-(owned?.amount||0));
  const pack=price?normalize(price.amount,price.unit):null;
  if(need>0&&(!price||!pack||pack.amount<=0||!Number.isFinite(price.rub)||price.rub<0||pack.unit!==(wanted?.unit||owned?.unit)))unknownPrices.push(foodId);
  if((need>0||stock.some(i=>i.foodId===foodId&&i.origin==='purchase'&&Number(i.costRub)>0))&&!verifiedPrice(price,prices))basisVerified=false;
  const packages=pack?.amount?Math.ceil((need-1e-8)/pack.amount):0;
  return {foodId,name:food?.name||foodId,section:food?.section||'Другие',unit:wanted?.unit||owned!.unit,required:wanted?.amount||0,available:owned?.amount||0,need,packages:Math.max(0,packages),packAmount:pack?.amount||0,packRub:price?.rub||0,buyAmount:Math.max(0,packages)*(pack?.amount||0),estimateRub:Math.round(Math.max(0,packages)*(price?.rub||0)*100)/100,surplus:Math.max(0,(owned?.amount||0)-(wanted?.amount||0))};
 }).sort((a,b)=>a.section.localeCompare(b.section,'ru')||a.name.localeCompare(b.name,'ru'));
 const remainingRub=Math.round(items.reduce((n,i)=>n+i.estimateRub,0)*100)/100,estimateRub=unknownPrices.length?null:Math.round((spentRub+remainingRub)*100)/100;
 return {items,spentRub:Math.round(spentRub*100)/100,remainingRub,estimateRub,overRub:estimateRub===null?null:Math.max(0,Math.round((estimateRub-menu.budgetRub)*100)/100),basisVerified:basisVerified&&!unknownPrices.length,unknownPrices,checkoutVerified:false};
}
