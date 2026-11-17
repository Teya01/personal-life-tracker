import {useEffect,useRef,useState,type CSSProperties} from 'react';
import type {Entity,Json,Profile} from '../domain/contracts';
import {friendlyError,logout,register,request,ApiError,type Session} from '../features/auth/client';
import {LocalDatabase,revisionForView,type LocalState} from '../features/sync/db';
import {SyncClient,HttpTransport,type SyncStatus} from '../features/sync/client';
import {forgetSession} from '../features/sync/session';
import {SchedulePanel} from '../features/planner/SchedulePanel';
import {preparePlan,readPlan} from '../features/planner/persistence';
import {Today} from '../features/planner/Today';
import {Week} from '../features/planner/Week';
import {Review} from '../features/balance/Review';
import {describeEntity} from '../features/sync/describe';
import {TaskForm} from '../features/planner/TaskForm';
import {Activity} from '../features/activity/Activity';
import {Learning} from '../features/learning/Learning';
import {Navigation,type Section} from './Navigation';
import {EditorialCover,editorialArt} from './EditorialCover';
import {Settings} from './Settings';
import {DataPanel} from '../features/export/DataPanel';
import {restoreSnapshot} from '../features/export/restore';
import type {PortableSnapshot} from '../features/export/json';
import {Meals} from '../features/meals/Meals';
import {Olympiads} from '../features/olympiads/Olympiads';
import {StudyPanel} from '../features/study/StudyPanel';
import {Setup as NotificationSetup} from '../features/notifications/Setup';
const empty:LocalState={revision:0,initialized:false,entities:[],pending:[],history:[]};
const data=(e:Entity):Record<string,Json>=>e.data&&typeof e.data==='object'&&!Array.isArray(e.data)?e.data:{};
const titleOf=(e:Entity)=>typeof data(e).title==='string'?String(data(e).title):'Задача без названия';
const labels:Record<SyncStatus,string>={local:'Сохранено локально',syncing:'Синхронизируем…',synced:'Синхронизировано',offline:'Сохранено локально · нет сети',conflict:'Есть конфликт версий',error:'Сохранено локально · обмен временно недоступен',locked:'Нужно войти снова'};
export function Workspace({session,onLocked,onSignedOut,onLogin}:{session:Session;onLocked:()=>void;onSignedOut:()=>void;onLogin:(s:Session&{recoveryCode?:string})=>void}){
  const [state,setState]=useState(empty),[status,setStatus]=useState<SyncStatus>('syncing'),[tab,setTab]=useState<Section>('today'),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const ref=useRef<SyncClient|null>(null),leaving=useRef(false),content=useRef<HTMLElement>(null);
  const seenTab=useRef<Section>('today'),pendingFocus=useRef(false);
  useEffect(()=>{
    let active=true;const db=new LocalDatabase(session.ownerId,{sessionExpires:session.expires});
    const client=new SyncClient(db,new HttpTransport(),()=>{if(!active)return;setStatus(client.status);if(client.status==='locked'){forgetSession();onLocked();return;}void db.read().then(s=>{if(active)setState(s);}).catch(()=>{if(active)setError('Не удалось открыть локальное хранилище.');});});ref.current=client;
    client.start();const expiry=window.setInterval(()=>{if(Date.now()>=session.expires){forgetSession();onLocked();}},60000);
    return()=>{active=false;window.clearInterval(expiry);client.stop();void db.close().catch(()=>{});if(ref.current===client)ref.current=null;};
  },[session.ownerId,session.expires,onLocked]);
  async function save(changes:Entity[],replan=true,viewRevision?:number){
    if(leaving.current)throw Error('signed_out');const client=ref.current;if(!client)throw Error('not_ready');
    let batch=changes;
    if(replan&&profile&&changes.some(e=>e.kind==='task')){
      const entities=[...new Map([...state.entities,...changes].map(e=>[e.id,e])).values()],previous=readPlan(entities);
      if(previous)batch=[...new Map([...changes,...preparePlan(entities,profile,new Date().toISOString(),previous.weekStart,changes.some(e=>e.kind==='progress')?'progress':'task-change')].map(e=>[e.id,e])).values()];
    }
    const mutation=await client.save(batch,viewRevision??revisionForView(state));setState(await client.db.read());void client.syncOnce().catch(()=>{});return mutation.baseRevision+1;
  }
  async function studyAction(path:string,body:Record<string,unknown>){
    if(leaving.current)throw Error('signed_out');const client=ref.current;if(!client)throw Error('not_ready');setBusy(true);
    try{
      const {viewRevision,...payload}=body;const basis=Number.isSafeInteger(viewRevision)?Number(viewRevision):revisionForView(state);await client.syncOnce();const current=await client.db.read();
      if(current.pending.length||!['/api/study/import','/api/study/refresh'].includes(path)&&current.revision!==basis)throw new ApiError(409,'study_changed');
      const result=await request(path,path==='/api/study/refresh'||path==='/api/study/import'?payload:{...payload,baseRevision:basis});await client.syncOnce();setState(await client.db.read());return result;
    }catch(e){if(e instanceof ApiError&&e.status===401){forgetSession();onLocked();}throw e;}finally{setBusy(false);}
  }
  async function olympiadRefresh(){
    if(leaving.current)throw Error('signed_out');const client=ref.current;if(!client)throw Error('not_ready');setBusy(true);
    try{await client.syncOnce();const current=await client.db.read();if(current.pending.length)throw new ApiError(409,'pending_changes');const result=await request('/api/olympiads/refresh',{});await client.syncOnce();setState(await client.db.read());return result;}
    catch(e){if(e instanceof ApiError&&e.status===401){forgetSession();onLocked();}throw e;}finally{setBusy(false);}
  }
  async function change(e:Entity,remove=false){if(leaving.current)return;setError('');try{const d=data(e),done=d.state==='done';if(d.workflow==='learning'){setTab('learning');return;}if(d.workflow==='activity'){setTab('activity');return;}if(d.category==='attempt'){setTab('olympiads');return;}if(d.tag==='meal-cook'||d.tag==='meal-pack'){setTab('meals');return;}await save([{...e,deleted:remove,data:remove?e.data:{...d,state:done?'todo':'done',remaining:done?Number(d.minutes)||0:0,...(!done&&d.passiveAfter?{completedAt:new Date().toISOString()}:{})}}]);}catch{setError('Не удалось сохранить изменение. Повтори попытку.');}}
  async function resolve(opId:string,choice:'server'|'local'){if(leaving.current)return;try{const client=ref.current;if(!client)return;await client.resolve(opId,choice,state.pending.find(p=>p.mutation.opId===opId)?.remoteRevision);setState(await client.db.read());void client.syncOnce().catch(()=>{});}catch{setError('Версия конфликта могла измениться. Проверь варианты и повтори выбор.');}}
  async function signOut(){
    const client=ref.current;if(!client||leaving.current)return;
    leaving.current=true;setBusy(true);let revoked=false;
    try{
      const durable=await client.db.read(),approved=durable.pending.map(p=>p.mutation.opId);
      if(approved.length&&!window.confirm(`На устройстве осталось изменений: ${approved.length}. Они ещё не синхронизированы. Выйти и удалить их с этого устройства?`))return;
      await logout();revoked=true;client.stop();
      await client.db.clearForLogout(approved);forgetSession();onSignedOut();
    }catch(e){
      if(revoked){forgetSession();onLocked();}else setError(friendlyError(e));
    }finally{leaving.current=false;setBusy(false);}
  }
  async function addPasskey(){setBusy(true);try{onLogin(await register());}catch(e){setError(friendlyError(e));}finally{setBusy(false);}}
  async function getSnapshot(){const current=await ref.current!.db.read();return {ownerId:session.ownerId,revision:current.revision,pendingCount:current.pending.length,entities:current.entities};}
  async function restoreData(file:PortableSnapshot|null,basis:number,transfer:boolean){
    const client=ref.current;if(!client||leaving.current)throw Error('not_ready');setBusy(true);
    try{await client.syncOnce();const current=await client.db.read();if(current.pending.length||current.revision!==basis||client.status!=='synced')throw Error('restore_conflict');
      if(file)await restoreSnapshot(file,{baseRevision:basis,transfer});else await request('/api/restore/rollback',{opId:crypto.randomUUID(),baseRevision:basis});
      await client.syncOnce();setState(await client.db.read());
    }finally{await client.syncOnce().catch(()=>{});setState(await client.db.read());setBusy(false);}
  }
  function downloadPending(){const blob=new Blob([JSON.stringify({format:'tracker-unsent-changes-v1',ownerId:session.ownerId,mutations:state.pending.map(p=>p.mutation)},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='nesinhronizirovannye-izmeneniya.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  const tasks=state.entities.filter(e=>e.kind==='task'&&!e.deleted&&!data(e).sourceRef),conflict=state.pending.find(p=>p.status==='conflict');
  const profileEntity=state.entities.find(e=>e.id==='profile'&&e.kind==='profile'&&!e.deleted),profile=profileEntity?.data as Profile|undefined;
  useEffect(()=>{if(seenTab.current!==tab){seenTab.current=tab;pendingFocus.current=true;}if(!pendingFocus.current)return;const heading=content.current?.querySelector('h1');if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:'nearest'});pendingFocus.current=false;}},[tab,Boolean(profile)]);
  const studyMode=data(state.entities.find(e=>e.id==='study-status')||{data:null} as Entity).mode;
  const checkedStudy=useRef(false);
  useEffect(()=>{if(studyMode!=='remote'||checkedStudy.current)return;checkedStudy.current=true;let active=true;void request('/api/study/refresh',{reason:'open'}).then(()=>{if(active)return ref.current?.syncOnce();}).catch(()=>{});return()=>{active=false;};},[studyMode]);
  return <>
    <div className="sync-bar row space-between"><p className="status" role="status" aria-live="polite">{labels[status]}{state.pending.length?` · ${state.pending.length}`:''}</p><button className="secondary" onClick={signOut} disabled={busy}>Выйти</button></div>
    <div className="workspace-layout" style={{'--editorial-art':`url("${editorialArt(tab)}")`} as CSSProperties}><Navigation current={tab} onSelect={setTab}/><EditorialCover section={tab}/><main id="main-content" tabIndex={-1} ref={content}><a className="back-to-sections" href="#section-navigation"><span aria-hidden="true">↑</span>Все разделы</a>

    {conflict&&<section className="conflict"><h2>Нужно выбрать версию</h2><p>На устройствах появились разные изменения. Твоя правка сохранена; выбери вариант для этой партии.</p>{conflict.mutation.changes.map(e=><div key={e.id}><p className="conflict-value"><strong>Мой вариант:</strong> {describeEntity(e,profile?.timezone,state.entities)}</p><p className="conflict-value"><strong>Синхронизированный:</strong> {describeEntity(conflict.remote?.find(r=>r.id===e.id),profile?.timezone,conflict.remote||[])}</p></div>)}<div className="row actions"><button disabled={busy} onClick={()=>resolve(conflict.mutation.opId,'server')}>Принять версию сервера</button><button className="secondary" disabled={busy} onClick={()=>resolve(conflict.mutation.opId,'local')}>Оставить мой вариант</button></div></section>}
    {tab==='today'?(profile?<Today onWorkflow={w=>setTab(w==='activity'?'activity':'learning')} entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}><TaskForm entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/></Today>:<p>Дождись загрузки профиля.</p>):tab==='week'?(profile?<><Week onWorkflow={w=>setTab(w==='activity'?'activity':'learning')} entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/><TaskForm entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/></>:<p>Дождись загрузки профиля.</p>):tab==='balance'?(profile?<Review entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/>:<p>Дождись загрузки профиля.</p>):tab==='notifications'?<NotificationSetup/>:tab==='activity'?(profile?<Activity entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/>:<p>Дождись загрузки профиля.</p>):tab==='learning'?(profile?<Learning entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/>:<p>Дождись загрузки профиля.</p>):tab==='meals'?(profile?<Meals entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/>:<p>Дождись загрузки профиля.</p>):tab==='olympiads'?(profile?<Olympiads entities={state.entities} profile={profile} busy={busy} revision={revisionForView(state)} onSave={save} onRefresh={olympiadRefresh}/>:<p>Дождись загрузки профиля.</p>):tab==='study'?(profile?<StudyPanel entities={state.entities} profile={profile} busy={busy} onAction={studyAction} revision={revisionForView(state)}/>:<p>Дождись загрузки профиля.</p>):tab==='schedule'?(profile?<SchedulePanel onWorkflow={w=>setTab(w==='activity'?'activity':'learning')} entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/>:<p>Для первого расчёта дождись загрузки профиля.</p>):tab==='tasks'?<><p className="eyebrow">На листе — яснее</p><h1>Задачи без <span className="accent">суеты.</span></h1><section className="hero"><div className="paper"><h2>Рабочие задачи</h2>{tasks.length?<ul className="task-list">{tasks.map(e=>{const d=data(e),done=d.state==='done';return <li className={'task'+(done?' done':'')} key={e.id}><div><strong className="task-title">{titleOf(e)}</strong><div className="muted">Оценка: {Number(d.minutes)||0} мин. · {done?'Завершено':`Осталось: ${Number(d.remaining)||0} мин.`}{Number(d.actualMinutes)>0?` · Факт: ${Number(d.actualMinutes)} мин.`:''}</div></div><div className="task-actions">{d.workflow?<button className="secondary" disabled={busy} onClick={()=>setTab(d.workflow==='activity'?'activity':'learning')}>Открыть {d.workflow==='activity'?'активность':'занятие'}</button>:d.tag==='meal-cook'||d.tag==='meal-pack'?<button className="secondary" disabled={busy} onClick={()=>setTab('meals')}>Отметить приготовление</button>:d.category==='attempt'?<button className="secondary" disabled={busy} onClick={()=>setTab('olympiads')}>Открыть участие</button>:<><button className="secondary" disabled={busy} aria-label={`${done?'Вернуть':'Завершить'} «${titleOf(e)}»`} onClick={()=>change(e)}>{done?'Вернуть':'Готово'}</button><button className="secondary" disabled={busy} aria-label={`Удалить «${titleOf(e)}»`} onClick={()=>change(e,true)}>Удалить</button></>}</div></li>;})}</ul>:<p className="empty">Пока чистый лист. Добавь первую задачу и оценку времени.</p>}</div>{profile&&<TaskForm entities={state.entities} profile={profile} busy={busy} onSave={save} revision={revisionForView(state)}/>}</section></>:<><Settings profile={profile} busy={busy} onAddPasskey={addPasskey}/><DataPanel ownerId={session.ownerId} revision={state.revision} pending={state.pending.length} busy={busy} getSnapshot={getSnapshot} onRestore={restoreData}/></>}
    {state.pending.length>0&&<p><button className="secondary" onClick={downloadPending}>Скачать несинхронизированные изменения</button></p>}
    {error&&<p className="message" role="alert">{error}</p>}
    </main></div>
  </>;
}
