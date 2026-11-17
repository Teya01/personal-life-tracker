import {useState} from 'react';
import type {Block,Entity,Profile} from '../../domain/contracts';
import {object,preparePlan,prepareProgress,prepareUndo,prepareMove,readPlan,readTasks,planMovements,type StoredPlan} from './persistence';
import {addDays,dateAt,duration,epoch,weekOf,localToInstant} from './time';

import {Conflicts} from './Conflicts';
import type {SaveChanges} from './TaskForm';
const dateLabel=(date:string)=>date.split('-').reverse().join('.');
export function SchedulePanel({entities,profile,busy,onSave,revision,onWorkflow,mode='schedule'}:{entities:Entity[];profile:Profile;busy:boolean;onSave:SaveChanges;revision:number;onWorkflow?:(w:string)=>void;mode?:'schedule'|'week'}){
  const plan=readPlan(entities),tasks=readTasks(entities);
  const [week,setWeek]=useState(plan?.weekStart||weekOf(new Date().toISOString(),profile.timezone));
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const [selected,setSelected]=useState(''),[actual,setActual]=useState('0'),[remaining,setRemaining]=useState('');
  const [moving,setMoving]=useState(''),[moveStart,setMoveStart]=useState(''),[moveBasis,setMoveBasis]=useState<number|null>(null),[factBasis,setFactBasis]=useState<number|null>(null);
  const disabled=busy||working;
  const title=(id:string)=>{const entity=entities.find(e=>e.id===id);return entity?String(object(entity.data).title||'Задача'):'Задача удалена';};
  const time=(instant:string)=>new Intl.DateTimeFormat('ru-RU',{timeZone:profile.timezone,hour:'2-digit',minute:'2-digit'}).format(new Date(instant));
  async function run(action:()=>Entity[],replan=false,viewRevision?:number){
    setWorking(true);setError('');
    try{await onSave(action(),replan,viewRevision);return true;}catch(e){setError(e instanceof Error&&e.message==='nothing_to_undo'?'Последний пересчёт уже отменён.':'Не удалось сохранить расчёт. Перенос возможен только в свободное будущее время этой недели; защищённые интервалы сохраняются.');return false;}
    finally{setWorking(false);}
  }
  function pin(block:Block){
    if(!plan)return;
    const entity=entities.find(e=>e.id==='active-plan')!;
    const result={...plan.result,blocks:plan.result.blocks.map(b=>b.id===block.id?{...b,locked:!b.locked}:b)};
    return run(()=>[{...entity,data:JSON.parse(JSON.stringify({...plan,result}))}]);
  }
  const history=entities.filter(e=>e.kind==='plan-history'&&!e.deleted).sort((a,b)=>{
    const left=object(object(a.data).next).createdAt,right=object(object(b.data).next).createdAt;return String(right).localeCompare(String(left));
  });
  const canUndo=plan&&history.some(e=>e.id===plan.historyId&&object(e.data).reverted===false);
  const first=plan?.weekStart||week;
  return <section className="planner">
    <p className="eyebrow">Время с опорой на жизнь</p>
    {mode==='week'?<h1>Неделя</h1>:<h1>Место для <span className="accent">главного.</span></h1>}
    <div className="paper planner-controls">
      <label>Неделя с понедельника<input type="date" value={week} disabled={disabled} onChange={e=>{if(e.target.value)setWeek(weekOf(e.target.value+'T12:00:00Z',profile.timezone));}}/></label>
      <div className="row"><button disabled={disabled} onClick={()=>run(()=>preparePlan(entities,profile,new Date().toISOString(),week))}>Рассчитать неделю</button>
        <button className="secondary" disabled={disabled||!canUndo} onClick={()=>run(()=>prepareUndo(entities,profile,new Date().toISOString()))}>Отменить пересчёт</button></div>
      <p className="muted">{profile.timezone} · рабочие задачи в будни. Срочное использует резерв; новая задача обновляет существующий план автоматически.</p>
    </div>
    {plan?<>
      <div className="planner-heading"><div><h2>План недели</h2><p>{dateLabel(first)}–{dateLabel(addDays(first,6))}</p></div>
        <p className="badge">Будущий резерв: {Math.round(plan.result.windows.filter(w=>w.kind==='reserve').reduce((n,w)=>n+duration(w),0))} мин.</p></div>
      <Conflicts result={plan.result} entities={entities}/>
      <div className="week-grid">{Array.from({length:7},(_,i)=>addDays(first,i)).map(date=>{
        const blocks=plan.result.blocks.filter(b=>dateAt(b.start,profile.timezone)===date);
        const protectedTimes=plan.result.protected.filter(p=>p.date===date);
        return <article className="paper day" key={date} aria-label={new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'))}>
          <h3>{new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'))}</h3>
          {blocks.length?<ol className="agenda">{blocks.map(b=><li key={b.id}>
            <div className="agenda-time">{time(b.start)}–{time(b.end)} · {Math.round(duration(b))} мин.</div>
            <strong>{title(b.taskId)}</strong>{tasks.find(t=>t.id===b.taskId)?.workflow&&<button className="secondary" onClick={()=>onWorkflow?.(tasks.find(t=>t.id===b.taskId)!.workflow!)}>Открыть процесс</button>}{tasks.find(t=>t.id===b.taskId)?.category==='attempt'&&<p className="muted">Старт и участие меняются в разделе «Олимпиады».</p>}
            <p className="muted">{b.state==='needs-review'?'Требует уточнения':b.state==='done'?'Факт отмечен':b.state==='doing'?'Начато':b.locked?'Время закреплено':'Запланировано'}</p>
            {!tasks.find(t=>t.id===b.taskId)?.workflow&&tasks.find(t=>t.id===b.taskId)?.category!=='attempt'&&epoch(b.start)>Date.now()&&b.state!=='done'&&<button className="secondary" disabled={disabled} onClick={()=>pin(b)} aria-label={`${b.locked?'Освободить':'Закрепить'} время «${title(b.taskId)}» ${time(b.start)}`}>{b.locked?'Освободить время':'Закрепить время'}</button>}
            {!tasks.find(t=>t.id===b.taskId)?.workflow&&tasks.find(t=>t.id===b.taskId)?.category!=='attempt'&&epoch(b.start)>Date.now()&&!['doing','done','needs-review'].includes(b.state||'')&&<details><summary onClick={()=>{setMoveBasis(revision);setMoving(b.id);setMoveStart(dateAt(b.start,profile.timezone)+'T'+time(b.start));}}>Перенести блок</summary>{moving===b.id&&<form className="stack" onSubmit={async e=>{e.preventDefault();if(await run(()=>prepareMove(entities,profile,b.id,localToInstant(moveStart.slice(0,10),moveStart.slice(11),profile.timezone),new Date().toISOString()),false,moveBasis??revision)){setMoving('');setMoveBasis(null);}}}><label>Новое начало<input type="datetime-local" required value={moveStart} onChange={e=>setMoveStart(e.target.value)}/></label><p>Продолжительность сохраняется. Новое время будет закреплено.</p><button disabled={disabled}>Сохранить перенос</button></form>}</details>}
          </li>)}</ol>:<p className="muted">Задач пока нет.</p>}
          <details><summary>Защищённое время</summary><ul className="routine">{protectedTimes.map(p=>{const saved=entities.find(e=>e.kind==='time-labels'&&!e.deleted&&object(e.data).targetId===p.id),family=Boolean((saved?object(saved.data).labels as string[]:[])?.includes('family'));return <li key={p.id}><span>{time(p.start)}–{time(p.end)}</span> <span>{p.label}{p.kind==='breakfast'&&family?' · семья':''}{p.kind==='weekly-review'?` · ${Math.round(duration(p))} мин.`:''}</span>{p.kind!=='weekly-review'&&<small> · {Math.round(duration(p))} мин.</small>}{p.kind==='breakfast'&&<label className="check"><input type="checkbox" key={p.id+':'+family} defaultChecked={family} disabled={disabled} onChange={e=>{const input=e.currentTarget,checked=input.checked;void run(()=>[{id:'time-labels:'+p.id,kind:'time-labels',revision:saved?.revision||0,deleted:false,data:{targetId:p.id,labels:checked?['family']:[]}}]).then(saved=>{if(!saved)input.checked=!checked;});}}/>Семейный завтрак</label>}</li>;})}</ul></details>
        </article>;
      })}</div>
    </>:<p className="empty">Оцени задачи и рассчитай первую неделю. Прошедшее время само по себе не отмечается выполненным.</p>}
    <details className="paper planner-detail"><summary>Отметить факт и остаток</summary>
      <form className="stack" onSubmit={e=>{e.preventDefault();if(!tasks.some(t=>t.id===selected)){setError('Выбери задачу.');return;}void run(()=>prepareProgress(entities,selected,Number(actual),Number(remaining),new Date().toISOString()),true,factBasis??revision);}}>
        <label>Задача для отметки<select value={selected} required disabled={disabled} onChange={e=>{setFactBasis(revision);setSelected(e.target.value);setRemaining(String(tasks.find(t=>t.id===e.target.value)?.remaining??''));}}><option value="">Выбери задачу</option>{tasks.filter(t=>!t.workflow).map(t=><option value={t.id} key={t.id}>{title(t.id)}</option>)}</select></label>
        <div className="field-grid"><label>Потрачено сейчас, минут<input type="number" min={0} step={1} required disabled={disabled} value={actual} onChange={e=>setActual(e.target.value)}/></label>
          <label>Осталось, минут<input type="number" min={0} step={1} required disabled={disabled} value={remaining} onChange={e=>setRemaining(e.target.value)}/></label></div>
        <button disabled={disabled}>Сохранить факт</button>
      </form>
    </details>
    <details className="paper planner-detail"><summary>История пересчётов · {history.length}</summary><ol>{history.slice(0,10).map(e=>{
      const d=object(e.data),next=d.next as unknown as StoredPlan,previous=d.previous as unknown as StoredPlan|null;
      const cause=d.cause==='task-change'?'Изменены задачи':d.cause==='progress'?'Уточнён факт':d.cause==='study-update'?'Обновлена учёба':d.cause==='move'?'Перенос вручную':'Ручной пересчёт';
      const show=(times:{start:string;end:string}[])=>times.length?times.map(b=>`${dateLabel(dateAt(b.start,profile.timezone))} ${time(b.start)}–${time(b.end)}`).join(', '):'Не размещено';
      return <li key={e.id}><p>{new Date(next.createdAt).toLocaleString('ru-RU',{timeZone:profile.timezone})} · {d.reverted?'Отменён':cause}</p>
        <ul>{planMovements(previous,next).map(move=><li className="plan-movement" key={move.taskId}><strong>{title(move.taskId)}</strong>: {show(move.before)} → {show(move.after)}</li>)}</ul></li>;
    })}</ol></details>
    {error&&<p className="message" role="alert">{error}</p>}
  </section>;
}
