import type {Entity,Profile} from '../../domain/contracts';
import {addDays,localToInstant} from '../planner/time';
import type {Equipment} from './prep';
export const mealRow=(id:string,kind:string,data:unknown,revision=0):Entity=>({id,kind,revision,deleted:false,data:JSON.parse(JSON.stringify(data))});
export function householdTasks(week:string,profile:Profile,equipment:Equipment):Entity[]{
 const saturday=addDays(week,-2),friday=addDays(week,-3),task=(tag:string,title:string,minutes:number,date:string,more:Record<string,unknown>={})=>{const id='household:'+week+':'+tag;return mealRow(id,'task',{id,title,minutes,remaining:minutes,priority:3,deadline:localToInstant(date,tag==='menu-review'?'20:00':'23:59',profile.timezone),notBefore:localToInstant(date,'09:00',profile.timezone),splittable:false,minBlock:minutes,dependsOn:[],state:'todo',category:'household',balanceAreaId:'home',menuWeek:week,tag,...more});};
 const load='household:'+week+':laundry-load',hang='household:'+week+':laundry-hang';
 return [task('menu-review','Проверить меню, запасы и сроки на упаковках',15,friday),task('shopping','Купить продукты · с дорогой',profile.household.shoppingMinutes,saturday),task('cleaning','Полная уборка',profile.household.cleaningMinutes,saturday),task('laundry-load','Загрузить стирку',10,saturday,{passiveAfter:{resource:'washer',minutes:equipment.cycleMinutes}}),task('laundry-hang','Развесить бельё',15,saturday,{dependsOn:[load],passiveAfter:{resource:'rack',minutes:equipment.dryMinutes}}),task('laundry-fold','Сложить и убрать сухое бельё',15,saturday,{dependsOn:[hang]})];
}
