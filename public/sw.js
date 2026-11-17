const CACHE='moy-ritm-shell-__SHELL_VERSION__';
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const response=await fetch('/shell-manifest.json',{cache:'no-store'});if(!response.ok)throw Error('shell_unavailable');
 const urls=await response.json();if(!Array.isArray(urls)||urls.some(u=>typeof u!=='string'||!u.startsWith('/')||u.startsWith('//')||u.startsWith('/api/')||u.startsWith('/auth/')))throw Error('invalid_shell');
 await (await caches.open(CACHE)).addAll(urls);
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('moy-ritm-shell-')&&key!==CACHE)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('message',event=>{if(event.data?.type==='ACTIVATE')self.skipWaiting();});
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);
 if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/')||url.pathname.startsWith('/auth/'))return;
 if(request.mode==='navigate'){event.respondWith(fetch(request).catch(async()=>{const cached=await (await caches.open(CACHE)).match('/',{ignoreVary:true});return cached||Response.error();}));return;}
 // These same-origin public URLs have no personalized variants. Module/CORS
 // requests may have an Origin header different from the precache request.
 if(url.pathname.startsWith('/assets/')||url.pathname.startsWith('/icons/')||url.pathname==='/manifest.webmanifest')event.respondWith((async()=>{const cached=await (await caches.open(CACHE)).match(request,{ignoreVary:true});return cached||fetch(request);})());
});
self.addEventListener('push',event=>event.waitUntil((async()=>{
 let data;try{data=event.data?.json();}catch{return;}
 if(!data||typeof data.jobId!=='string'||!Number.isFinite(Date.parse(data.expiresAt))||Date.now()>=Date.parse(data.expiresAt))return;
 // Recheck cancellation and quiet hours after provider-side/offline delays.
 let response;try{response=await fetch('/api/push/gate',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({id:data.jobId})});}catch{return;}
 if(!response.ok||!(await response.json()).allowed||Date.now()>=Date.parse(data.expiresAt))return;
 await self.registration.showNotification(String(data.title||'Мой ритм').slice(0,200),{body:String(data.body||'Открой свой план.').slice(0,300),tag:data.jobId,icon:'/icons/icon-192.png',badge:'/icons/icon-192.png',data:{url:'/'}});
})()));
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil((async()=>{const list=await self.clients.matchAll({type:'window',includeUncontrolled:true});for(const client of list)if(new URL(client.url).origin===self.location.origin){await client.focus();return;}await self.clients.openWindow('/');})());});
