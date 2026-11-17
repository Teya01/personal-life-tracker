import {request} from '../auth/client';
export async function preparePwa(){
 if(!import.meta.env.PROD||!('serviceWorker' in navigator))return null;
 return navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'});
}
export function watchPushPermission(){
 if(!('Notification' in window))return ()=>{};
 const check=()=>{if(Notification.permission!=='granted')void request('/api/push/permission',{permission:Notification.permission}).catch(()=>{});};
 const visible=()=>{if(document.visibilityState==='visible')check();};
 window.addEventListener('focus',check);document.addEventListener('visibilitychange',visible);check();
 return()=>{window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',visible);};
}
