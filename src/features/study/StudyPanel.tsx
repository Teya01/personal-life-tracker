import {useEffect,useState} from 'react';
import type {Entity,Json,Profile} from '../../domain/contracts';
import {object} from '../planner/persistence';
import {ApiError,request} from '../auth/client';
import {STUDY_URL,safeLink} from './types';
import {useStudyDraft} from './useStudyDraft';
type Action=(path:string,body:Record<string,unknown>)=>Promise<unknown>;
type FormAction=(path:string,body:Record<string,unknown>)=>Promise<boolean>;
const stateName=(data:Record<string,Json>)=>data.notApplicable?'Не относится':data.kind==='team'&&data.teamReady?'Команда сформирована':data.submitted===true?'Сдано':data.submitted===false?'Не сдано':'Нужна отметка';
function dateTime(instant:Json|undefined,zone:string){return typeof instant==='string'?new Date(instant).toLocaleString('ru-RU',{timeZone:zone,dateStyle:'short',timeStyle:'short'}):'—';}
function DraftNotice({draft}:{draft:ReturnType<typeof useStudyDraft>}){return draft.outdated?<div className="message"><p>Данные обновились на другом устройстве. Твой черновик сохранён. Проверь новые данные перед сохранением.</p><button type="button" className="secondary" onClick={draft.acceptCurrent}>Использовать текущую версию</button></div>:null;}
function HomeworkCard({entity,entities,profile,busy,act,revision}:{entity:Entity;entities:Entity[];profile:Profile;busy:boolean;act:FormAction;revision:number}){
  const data=object(entity.data),stages=entities.filter(e=>e.kind==='task'&&!e.deleted&&object(object(e.data).sourceRef).id===entity.id&&!object(e.data).blockedReason);
  const live=data.submitted||data.notApplicable||data.kind==='team'&&data.teamReady?0:stages.length?stages.reduce((n,e)=>n+Number(object(e.data).remaining||0),0):data.remainingMinutes;
  const draft=useStudyDraft({status:data.notApplicable?'not-applicable':data.submitted===true?'submitted':data.submitted===false?'not-submitted':'',remaining:live===null||live===undefined?'':String(live),percent:data.progressPercent===null?'':String(data.progressPercent),prerequisite:String(Array.isArray(data.prerequisites)?data.prerequisites[0]||'':'')},revision);
  const {status,remaining,percent,prerequisite}=draft.values;
  const recordings=entities.filter(e=>e.kind==='task'&&!e.deleted&&object(object(e.data).sourceRef).type==='lecture');
  return <article className="paper homework-card"><p className="eyebrow">{String(data.subject)}</p><h3>{String(data.title)}</h3><p className="badge homework-state">{stateName(data)}</p>
    <p>Срок: <strong>{dateTime(data.officialDeadline,profile.timezone)}</strong><br/><span className="muted">{dateTime(data.officialDeadline,'Europe/Moscow')} МСК</span></p>
    <p className="muted">Остаток: {live===null||live===undefined?'нужна оценка':`${live} мин.`}{data.progressPercent!==null&&data.progressPercent!==undefined?` · Готовность: ${data.progressPercent}%`:''}</p>
    <div className="row">{typeof data.url==='string'&&safeLink(data.url)&&<a href={data.url} target="_blank" rel="noreferrer">Условие</a>}{typeof data.submissionUrl==='string'&&safeLink(data.submissionUrl)&&<a href={data.submissionUrl} target="_blank" rel="noreferrer">Место сдачи</a>}</div>
    {data.kind==='team'&&data.teamReady?<p>Повторная задача создания команды не нужна.</p>:<form className="stack" onSubmit={async e=>{e.preventDefault();const body:Record<string,unknown>={sourceId:entity.id,status,prerequisite,viewRevision:draft.viewRevision};if(remaining!=='')body.remainingMinutes=Number(remaining);if(percent!=='')body.progressPercent=Number(percent);if(await act('/api/study/homework',body))draft.saved();}}>
      <label>Статус сдачи<select value={status} required disabled={busy} onChange={e=>draft.edit('status',e.target.value)}><option value="">Уточни статус</option><option value="not-submitted">Не сдано</option><option value="submitted">Сдано</option><option value="not-applicable">Не относится</option></select></label>
      <div className="study-fields"><label>Остаток с проверкой и сдачей, минут<input type="number" min={0} max={10080} step={1} value={remaining} disabled={busy} onChange={e=>draft.edit('remaining',e.target.value)}/></label><label>Готовность, %<input type="number" min={0} max={100} step={1} value={percent} disabled={busy} onChange={e=>draft.edit('percent',e.target.value)}/></label></div>
      <label>Нужная запись перед ДЗ<select value={prerequisite} disabled={busy} onChange={e=>draft.edit('prerequisite',e.target.value)}><option value="">Не требуется / уже изучено</option>{recordings.map(e=><option key={e.id} value={e.id}>{String(object(e.data).title)}</option>)}</select></label>
      <DraftNotice draft={draft}/><button disabled={busy}>Сохранить отметки</button></form>}
    <p className="muted">Процент готовности не заменяет оценку минут. Сдача подтверждается только твоей отметкой.</p>
  </article>;
}
function RecordingCard({event,task,profile,busy,act,revision}:{event:Entity;task:Entity;profile:Profile;busy:boolean;act:FormAction;revision:number}){
  const data=object(event.data),work=object(task.data),window=object(work.desiredWindow);
  const draft=useStudyDraft({url:String(data.recordingUrl||''),date:String(window.date||''),remaining:String(work.remaining||0),notes:String(work.notes||'')},revision);
  const {url,date,remaining,notes}=draft.values;
  return <article className="paper recording-card"><p className="eyebrow">{String(data.date)} · {String(data.starts)}–{String(data.ends)} МСК</p><h3>{String(data.subject)}</h3>
    <p className="badge">{work.state==='done'?'Просмотрено':work.blockedReason==='waiting-recording'?'Ждёт запись':work.blockedReason==='source-review'?'Уточни изменение':'Готово к планированию'}</p>
    <p>Просмотр {Number(work.lectureMinutes)||0} + конспект {Number(work.notesMinutes)||0} мин. · остаток {Number(work.remaining)||0} мин.</p>
    <form className="stack" onSubmit={async e=>{e.preventDefault();if(await act('/api/study/recording',{sourceId:event.id,url,date,remainingMinutes:Number(remaining),notes,viewRevision:draft.viewRevision}))draft.saved();}}>
      <label>Ссылка на запись<input type="url" placeholder="https://…" value={url} required disabled={busy} onChange={e=>draft.edit('url',e.target.value)}/></label>
      <div className="study-fields"><label>Утро просмотра ({profile.timezone})<input type="date" required value={date} disabled={busy} onChange={e=>draft.edit('date',e.target.value)}/></label><label>Остаток, минут<input type="number" min={0} max={10080} required value={remaining} disabled={busy} onChange={e=>draft.edit('remaining',e.target.value)}/></label></div>
      <label>Мой конспект<textarea rows={3} maxLength={10000} value={notes} disabled={busy} onChange={e=>draft.edit('notes',e.target.value)}/></label>
      <DraftNotice draft={draft}/><button disabled={busy}>Сохранить запись</button>
      <button type="button" className="secondary" disabled={busy||work.state==='done'} onClick={async()=>{if(await act('/api/study/recording',{sourceId:event.id,completed:true,notes,viewRevision:draft.viewRevision}))draft.saved();}}>Отметить просмотренным</button>
    </form>
  </article>;
}
export function StudyPanel({entities,profile,busy,onAction,revision}:{entities:Entity[];profile:Profile;busy:boolean;onAction:Action;revision:number}){
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[runtimeStatus,setRuntimeStatus]=useState<Record<string,Json>>({});
  const [scheduleFile,setScheduleFile]=useState<File|null>(null),[deadlineFile,setDeadlineFile]=useState<File|null>(null),[format,setFormat]=useState('html'),[all,setAll]=useState(false);
  const status:Record<string,Json>={...object(entities.find(e=>e.id==='study-status')?.data||{}),nextCheck:runtimeStatus.nextCheck};
  useEffect(()=>{let active=true;request<Record<string,Json>>('/api/study/status').then(value=>{if(active)setRuntimeStatus(value);}).catch(()=>{});return()=>{active=false;};},[]);
  const act:FormAction=async(path,body)=>{setWorking(true);setError('');setMessage('');try{const response=await onAction(path,body);if(response&&typeof response==='object'&&'lastAttempt' in response)setRuntimeStatus(response as Record<string,Json>);setMessage('Изменения сохранены.');return true;}catch(e){setError(e instanceof ApiError&&e.status===409?'Данные обновились или есть неотправленные правки. Дождись синхронизации и повтори действие.':e instanceof ApiError&&e.status===422?'Не удалось распознать обе вкладки. Последние данные сохранены. Проверь формат файлов.':'Не удалось обновить данные. Проверь сеть и повтори попытку.');return false;}finally{setWorking(false);}};
  const disabled=busy||working,events=entities.filter(e=>e.kind==='source-event'&&!e.deleted),homework=entities.filter(e=>e.kind==='homework'&&!e.deleted);
  const reviews=entities.filter(e=>['source-event','homework'].includes(e.kind)&&!e.deleted&&object(e.data).sourceReview);
  const recordings=events.flatMap(event=>{const task=entities.find(e=>e.id==='replay:'+event.id&&!e.deleted);return task?[{event,task}]:[];});
  const settings=object(entities.find(e=>e.id==='study-settings')?.data||{}),groups=object(settings.groups);
  const subjects=[...new Set(events.map(e=>String(object(e.data).subject)))].sort();
  const upcoming=events.filter(e=>String(object(e.data).date)>=new Date().toLocaleDateString('en-CA',{timeZone:profile.timezone})).sort((a,b)=>(String(object(a.data).date)+String(object(a.data).starts)).localeCompare(String(object(b.data).date)+String(object(b.data).starts)));
  return <section className="study"><p className="eyebrow">Учиться в своём темпе</p><h1>Учёба без <span className="accent">потерь.</span></h1>
    <div className="paper study-connect"><h2>Расписание и дедлайны</h2><p><a href={STUDY_URL} target="_blank" rel="noreferrer">Исходная Google Sheets</a> · только чтение · время источника — МСК</p>
      <p>Последняя успешная проверка: {dateTime(status.lastSuccessful,profile.timezone)}</p>{status.nextCheck&&<p className="muted">Следующее фоновое пробуждение: {new Date(Number(status.nextCheck)).toLocaleString('ru-RU',{timeZone:profile.timezone})}</p>}
      <button disabled={disabled} onClick={()=>act('/api/study/refresh',{reason:'manual'})}>{status.mode?'Обновить из Google Sheets':'Подключить Google Sheets'}</button>
      {status.error&&<p className="message">Источник сейчас недоступен или изменился. Последний успешный снимок сохранён; можно импортировать файлы.</p>}
      {Array.isArray(status.issues)&&status.issues.length>0&&<details><summary>Замечания к источнику · {status.issues.length}</summary><ul>{status.issues.map((issue,i)=><li key={i}>{String(issue)}</li>)}</ul></details>}
      <details><summary>Импорт из файлов</summary><form className="stack" onSubmit={async e=>{e.preventDefault();if(!scheduleFile||!deadlineFile){setError('Выбери оба файла.');return;}if(scheduleFile.size>1048576||deadlineFile.size>1048576){setError('Каждый файл должен быть не больше 1 МБ.');return;}await act('/api/study/import',{format,schedule:await scheduleFile.text(),deadlines:await deadlineFile.text()});}}>
        <p className="muted">Два файла: отдельно расписание и дедлайны. Для CSV выгрузи каждую вкладку из Google Sheets. XLSX сначала экспортируй в CSV.</p>
        <label>Формат<select value={format} disabled={disabled} onChange={e=>setFormat(e.target.value)}><option value="html">HTML</option><option value="csv">CSV</option></select></label>
        <label>Файл расписания<input type="file" accept=".html,.htm,.csv" required disabled={disabled} onChange={e=>setScheduleFile(e.target.files?.[0]||null)}/></label><label>Файл дедлайнов<input type="file" accept=".html,.htm,.csv" required disabled={disabled} onChange={e=>setDeadlineFile(e.target.files?.[0]||null)}/></label><button disabled={disabled}>Импортировать файлы</button>
      </form></details>
    </div>
    {error&&<p className="message" role="alert">{error}</p>}{message&&<p className="message">{message}</p>}
    {Array.isArray(status.recentChanges)&&status.recentChanges.length>0&&<details className="paper"><summary>Обновления расписания и сроков · {status.recentChanges.length}</summary><ul>{status.recentChanges.map((raw,i)=>{const change=object(raw);return <li key={i}><strong>{String(change.subject)}</strong>: {String(change.before)} → {String(change.after)}</li>;})}</ul></details>}
    {reviews.length>0&&<section className="paper"><h2>Изменения требуют проверки</h2>{reviews.map(e=><article key={e.id}><p><strong>{String(object(e.data).subject)}</strong> · {String(object(e.data).date||object(e.data).title)}</p><p>Запись исчезла или сопоставление неоднозначно. Личные заметки сохранены.</p><div className="row">{(object(e.data).proposed||object(e.data).inactiveSource)&&<button disabled={disabled} onClick={()=>act('/api/study/review',{sourceId:e.id,choice:'accept'})}>Принять обновление</button>}<button className="secondary" disabled={disabled} onClick={()=>act('/api/study/review',{sourceId:e.id,choice:'keep'})}>Оставить прежнее</button><button className="secondary" disabled={disabled} onClick={()=>act('/api/study/review',{sourceId:e.id,choice:'remove'})}>Убрать из расписания</button></div></article>)}</section>}
    <h2>Домашние задания</h2>{homework.length?<div className="study-grid">{homework.map(e=><HomeworkCard key={e.id} entity={e} entities={entities} profile={profile} busy={disabled} act={act} revision={revision}/>)}</div>:<p>Задания появятся после первого импорта.</p>}
    <h2>Записи и конспекты</h2><p>Просмотры — следующим утром от московской даты лекции. Если утро пропущено, выбери новую дату; время работы и сна не сокращается.</p><button className="secondary" onClick={()=>setAll(!all)}>{all?'Показать первые записи':'Показать все записи'}</button><div className="study-grid">{(all?recordings:recordings.slice(0,6)).map(({event,task})=><RecordingCard key={event.id} event={event} task={task} profile={profile} busy={disabled} act={act} revision={revision}/>)}</div>
    <details className="paper"><summary>Ближайшие занятия · {upcoming.length}</summary><ol>{upcoming.slice(0,20).map(e=>{const d=object(e.data);return <li key={e.id}><strong>{String(d.subject)}</strong> · {String(d.date)} {String(d.starts)}–{String(d.ends)} МСК · {d.kind==='lecture'&&entities.some(t=>t.id==='replay:'+e.id)?'эфир как справка, просмотр в записи':'онлайн'} · {typeof d.url==='string'&&safeLink(d.url)&&<a href={d.url} target="_blank" rel="noreferrer">Открыть</a>}</li>;})}</ol></details>
    <details className="paper"><summary>Группы по дисциплинам</summary>{subjects.map(subject=><label className="group-setting" key={subject}>{subject}<select value={String(groups[subject]??profile.study.group)} disabled={disabled} onChange={e=>act('/api/study/groups',{subject,group:Number(e.target.value)})}><option value="1">Группа 1</option><option value="2">Группа 2</option></select></label>)}</details>
  </section>;
}
