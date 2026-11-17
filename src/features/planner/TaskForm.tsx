import {useState} from 'react';
import {Temporal} from '@js-temporal/polyfill';
import type {Entity,Profile} from '../../domain/contracts';
import {object} from './persistence';
import {readAreas} from '../balance/model';
export type SaveChanges=(changes:Entity[],replan?:boolean,viewRevision?:number)=>Promise<void|number>;
export function TaskForm({entities,profile,busy,onSave,revision}:{entities:Entity[];profile:Profile;busy:boolean;onSave:SaveChanges;revision:number}){
 const [title,setTitle]=useState(''),[minutes,setMinutes]=useState('30'),[category,setCategory]=useState('work'),[priority,setPriority]=useState('1'),[deadline,setDeadline]=useState(''),[split,setSplit]=useState(true),[minimum,setMinimum]=useState('15'),[urgent,setUrgent]=useState(false),[area,setArea]=useState(()=>readAreas(entities,profile)[0].id),[goal,setGoal]=useState(''),[working,setWorking]=useState(false),[error,setError]=useState(''),[basis,setBasis]=useState<number|null>(null);
 const edit=()=>setBasis(old=>old??revision),areas=readAreas(entities,profile),goals=entities.filter(e=>e.kind==='goal'&&!e.deleted&&object(e.data).areaId===area);
 async function add(event:React.FormEvent){event.preventDefault();setError('');const duration=Number(minutes),min=Number(minimum);
  if(!areas.some(a=>a.id===area)){setError('Выбери действующую сферу баланса.');return;}
  if(!title.trim()||!Number.isSafeInteger(duration)||duration<1||duration>1440||!Number.isSafeInteger(min)||min<1||min>1440){setError('Нужны название, оценка и минимальный блок от 1 до 1440 минут.');return;}
  setWorking(true);try{const id=crypto.randomUUID(),due=deadline?Temporal.PlainDateTime.from(deadline).toZonedDateTime(profile.timezone,{disambiguation:'reject'}).toInstant().toString():null;
   await onSave([{id,kind:'task',revision:0,deleted:false,data:{id,title:title.trim(),minutes:duration,remaining:duration,priority:Number(priority),deadline:due,splittable:split,minBlock:Math.min(duration,min),urgent:category==='work'&&urgent,dependsOn:[],state:'todo',category,balanceAreaId:area,goalId:goal||null}}],true,basis??revision);setTitle('');setDeadline('');setBasis(null);
  }catch{setError('Не удалось сохранить задачу. Текст оставлен в форме.');}finally{setWorking(false);}}
 return <section className="paper note task-entry"><p className="eyebrow">Освободи голову</p><h2>Записать задачу</h2><form className="stack" onSubmit={add} onChange={edit}>
 <label>Название задачи<input required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)}/></label><label>Оценка, минут<input type="number" min={1} max={1440} required value={minutes} onChange={e=>setMinutes(e.target.value)}/></label>
 <details><summary>Параметры планирования</summary><div className="stack planning-fields"><label>Область<select value={category} onChange={e=>setCategory(e.target.value)}><option value="work">Работа</option><option value="personal">Личное</option><option value="study">Учёба</option></select></label>
 <label>Сфера баланса<select value={area} onChange={e=>{setArea(e.target.value);setGoal('');}}>{areas.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label><label>Цель<select value={goal} onChange={e=>setGoal(e.target.value)}><option value="">Без цели</option>{goals.map(g=><option value={g.id} key={g.id}>{String(object(g.data).title)}</option>)}</select></label>
 <label>Важность<select value={priority} onChange={e=>setPriority(e.target.value)}><option value="1">Обычная</option><option value="2">Важная</option><option value="3">Высокая</option></select></label><label>Срок ({profile.timezone})<input type="datetime-local" value={deadline} onChange={e=>setDeadline(e.target.value)}/></label>
 <label className="check"><input type="checkbox" checked={urgent} disabled={category!=='work'} onChange={e=>setUrgent(e.target.checked)}/>Срочная рабочая задача</label><label className="check"><input type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/>Можно делить на блоки</label><label>Минимальный блок, минут<input type="number" min={1} max={1440} required value={minimum} onChange={e=>setMinimum(e.target.value)}/></label></div></details>
 <button disabled={busy||working}>Добавить задачу</button></form>{error&&<p role="alert" className="message">{error}</p>}</section>;
}
