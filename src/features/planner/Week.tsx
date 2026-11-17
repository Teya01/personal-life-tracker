import type {Entity,Profile} from '../../domain/contracts';
import {SchedulePanel} from './SchedulePanel';
import type {SaveChanges} from './TaskForm';
export function Week(props:{entities:Entity[];profile:Profile;busy:boolean;onSave:SaveChanges;revision:number;onWorkflow?:(w:string)=>void}){
 return <div className="week-screen"><SchedulePanel {...props} mode="week"/></div>;
}
