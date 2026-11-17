import {it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
function worker(){
 const events:Record<string,(event:Record<string,unknown>)=>void>={},show=vi.fn(),fetch=vi.fn(async()=>Response.json({allowed:true}));
 const match=vi.fn(async(_request:unknown,options?:{ignoreVary?:boolean})=>options?.ignoreVary?new Response('cached-public-shell'):undefined);
 runInNewContext(readFileSync('public/sw.js','utf8'),{self:{location:{origin:'https://tracker.test'},addEventListener:(name:string,handler:typeof events[string])=>{events[name]=handler;},registration:{showNotification:show}},Date,URL,Response,fetch,caches:{open:async()=>({match})}});
 return {events,show,fetch,async push(data:unknown){let pending:Promise<unknown>|undefined;events.push({data:{json:()=>data},waitUntil:(p:Promise<unknown>)=>{pending=p;}});await pending;}};
}
it('pushс просроченным сроком или отменой не показывает уведомление после офлайна',async()=>{
 const sw=worker();await sw.push({jobId:'a',title:'Старое',expiresAt:new Date(Date.now()-1).toISOString()});expect(sw.show).not.toHaveBeenCalled();expect(sw.fetch).not.toHaveBeenCalled();
 sw.fetch.mockResolvedValue(Response.json({allowed:false}));await sw.push({jobId:'b',title:'Отменено',expiresAt:new Date(Date.now()+60000).toISOString()});expect(sw.show).not.toHaveBeenCalled();
});
it('публичный хешированный файл доступен офлайн при Vary:Origin и другом mode запроса',async()=>{
 const sw=worker();let response:Promise<Response>|undefined;
 sw.events.fetch({request:{method:'GET',mode:'cors',url:'https://tracker.test/assets/app-hash.js'},respondWith:(p:Promise<Response>)=>{response=p;}});
 expect(await (await response)!.text()).toBe('cached-public-shell');expect(sw.fetch).not.toHaveBeenCalled();
});
it('актуальный push перепроверяется сервером и запрашивает показ, сбой gate не выдаётся за получение',async()=>{
 const sw=worker();await sw.push({jobId:'a',title:'Задача',body:'Пора',expiresAt:new Date(Date.now()+60000).toISOString()});expect(sw.show).toHaveBeenCalledTimes(1);
 expect(sw.fetch).toHaveBeenCalledWith('/api/push/gate',expect.objectContaining({method:'POST',credentials:'same-origin',cache:'no-store'}));
 sw.fetch.mockRejectedValue(Error('offline'));await sw.push({jobId:'b',expiresAt:new Date(Date.now()+60000).toISOString()});expect(sw.show).toHaveBeenCalledTimes(1);
});
it('serviceworkerне перехватывает API, вход и сторонние запросы для кэширования',()=>{
 const sw=worker(),respond=vi.fn();for(const path of ['/api/snapshot','/auth/session','https://example.test/data'])sw.events.fetch({request:{method:'GET',mode:'cors',url:new URL(path,'https://tracker.test').href},respondWith:respond});expect(respond).not.toHaveBeenCalled();
});
