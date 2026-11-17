import {useEffect,useState} from 'react';
import {ApiError,request} from '../auth/client';
type Status={permission:string;subscribed:boolean;jobs:{id:string;status:string;reason:string|null;due:number}[];nextWake?:number};
const stateNames:Record<string,string>={queued:'Ожидает отправки',preparing:'Готовится',dispatching:'Отправляется',accepted:'Принято push-сервисом',uncertain:'Исход отправки неизвестен',failed:'Ошибка отправки',cancelled:'Отменено',skipped:'Уже неактуально'};
export function Setup(){
 const [config,setConfig]=useState<{publicKey:string}|null>(null),[status,setStatus]=useState<Status|null>(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[update,setUpdate]=useState<ServiceWorker|null>(null);
 const supported='serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window&&window.isSecureContext;
 const permission='Notification' in window?Notification.permission:'unsupported';
 const standalone=window.matchMedia('(display-mode: standalone)').matches||('standalone' in navigator&&navigator.standalone===true);
 const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1;
 const refresh=async()=>setStatus(await request<Status>('/api/push/status'));
 useEffect(()=>{
  let active=true;request<{publicKey:string}>('/api/push/config').then(c=>{if(active)setConfig(c);}).catch(()=>{if(active)setError('Настройки пока недоступны. Проверь подключение.');});
  void refresh().catch(()=>{});
  if(supported&&import.meta.env.PROD)navigator.serviceWorker.ready.then(reg=>{if(active){setReady(true);setUpdate(reg.waiting);}reg.addEventListener('updatefound',()=>{reg.installing?.addEventListener('statechange',()=>{if(active)setUpdate(reg.waiting);});});});
  const timer=window.setInterval(()=>{void refresh().catch(()=>{});},10000);return()=>{active=false;window.clearInterval(timer);};
 },[supported]);
 async function enable(){
  setBusy(true);setError('');setMessage('');
  try{
   // Permission request is the first asynchronous action in the click gesture.
   const permission=await Notification.requestPermission();if(permission!=='granted'){await request('/api/push/permission',{permission});await refresh();return;}
   const registration=await navigator.serviceWorker.ready,key=Uint8Array.from(atob(config!.publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
   const subscription=await registration.pushManager.getSubscription()||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
   setStatus(await request<Status>('/api/push/subscribe',{subscription:subscription.toJSON()}));setMessage('Подписка сохранена. Проверь доставку на этом устройстве.');
  }catch{setError('Не удалось включить уведомления. Проверь разрешение браузера и запуск со значка на iPhone.');}finally{setBusy(false);}
 }
 async function disable(){setBusy(true);try{await request('/api/push/unsubscribe',{});const reg=await navigator.serviceWorker.getRegistration();await (await reg?.pushManager.getSubscription())?.unsubscribe();await refresh();setMessage('Уведомления для этого устройства отключены.');}catch{setError('Не удалось отключить подписку на сервере. Проверь связь и повтори.');}finally{setBusy(false);}}
 async function test(){setBusy(true);setError('');try{const result=await request<{due:string}>('/api/push/test',{});setMessage('Проверка запланирована на '+new Date(result.due).toLocaleTimeString('ru-RU')+'. Закрой трекер, оставив интернет включённым. Тихие часы действуют и для теста.');await refresh();}catch(e){setError(e instanceof ApiError&&e.status===429?'Предыдущая проверка ещё в очереди.':'Не удалось запланировать проверку.');}finally{setBusy(false);}}
 return <section className="notifications"><p className="eyebrow">Свой ритм — под рукой</p><h1>Уведомления и установка</h1>
  <article className="paper"><h2>На телефоне и компьютере</h2><p>iPhone: открой трекер в Safari, добавь значок и запускай приложение с него.</p><p>Safari → Поделиться → На экран «Домой».</p><p>На Mac можно пользоваться Safari или выбрать «Файл → Добавить в Dock».</p><p>Режим: {standalone?'приложение со значка':'вкладка браузера'}. Оболочка доступна без сети после первого успешного открытия; первый вход требует интернета.</p>{update&&<button onClick={()=>{update.postMessage({type:'ACTIVATE'});navigator.serviceWorker.addEventListener('controllerchange',()=>location.reload(),{once:true});}}>Обновить приложение</button>}</article>
  <article className="paper"><h2>Это устройство</h2><p>Разрешение браузера: {permission==='granted'?'разрешено':permission==='denied'?'запрещено':permission==='default'?'ещё не выбрано':'не поддерживается'}.</p><p>Подписка: {status?.subscribed?'сохранена':'не включена'}.</p>
   {!supported&&<p className="message">Фоновые уведомления здесь недоступны. На iPhone используй установленное приложение из Safari.</p>}
   {supported&&ios&&!standalone&&<p className="message">Сначала добавь PWA на главный экран и открой со значка.</p>}
   {supported&&!import.meta.env.PROD&&<p>Установка и уведомления доступны в собранной версии приложения.</p>}
   {permission==='denied'&&<p>Верни разрешение в настройках уведомлений Safari или приложения на iPhone, затем нажми «Включить уведомления».</p>}
   <div className="row actions"><button disabled={busy||!config||!ready||!supported||ios&&!standalone} onClick={enable}>Включить уведомления</button><button className="secondary" disabled={busy||!status?.subscribed} onClick={test}>Проверить через 30 секунд</button><button className="secondary" disabled={busy||!status?.subscribed} onClick={disable}>Отключить на устройстве</button></div>
   <p className="muted">Все отправки учитывают сон. Ответ push-сервиса не подтверждает показ на экране. При выходе из профиля подписка этого устройства отключается.</p>
   {location.hostname==='localhost'&&<p className="muted">В этом локальном режиме отправка работает, пока запущен сервер. Круглосуточная доставка появится после размещения и проверки облачной версии.</p>}
  </article>
  {message&&<p className="message" aria-live="polite">{message}</p>}{error&&<p className="message" role="alert">{error}</p>}
  {!!status?.jobs.length&&<article className="paper"><h2>Последние отправки</h2><ul>{status.jobs.map(job=><li key={job.id}>{new Date(job.due).toLocaleString('ru-RU')} · {stateNames[job.status]||job.status}{job.reason==='quiet'?' · ждёт окончания сна':''}</li>)}</ul></article>}
 </section>;
}
