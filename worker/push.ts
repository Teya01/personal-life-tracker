import {buildPushPayload} from '@block65/webcrypto-web-push';
import type {PushSubscription as Subscription} from '@block65/webcrypto-web-push';
import type {Entity,Profile} from '../src/domain/contracts';
import {validateProfile} from '../src/domain/profile';
import {object} from '../src/features/planner/persistence';
import {deriveReminders,deliveryWindow,studyEvents,type PlannedReminder} from './reminders';
import {Store} from './store';
import {armEarlier} from './alarms';
import {digest,HttpError,type Reply} from './auth';
type Device={id:string;owner:string;token_hash:string;permission:string;subscription:string|null;epoch:number};
type Job={id:string;device:string;semantic:string;epoch:number;due:number;status:string;lease:number|null;tries:number;body:string;reason:string|null};
type QueueReminder=Omit<PlannedReminder,'kind'>&{kind:PlannedReminder['kind']|'test'};
const active="'queued','preparing','dispatching'",terminal="'accepted','uncertain'";
const cookieName='__Host-tracker_device';
const tokenFrom=(cookies:string)=>cookies.split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';
const reply=(body:unknown,cookies?:string[]):Reply=>({status:200,body:JSON.stringify(body),cookies});
export class PushService{
 private reconciling:Promise<void>|null=null;
 private keysPromise:Promise<{publicKey:string;privateKey:string}>|null=null;
 constructor(private db:D1Database,private storage:DurableObjectStorage,private origin:string){
  storage.sql.exec(`CREATE TABLE IF NOT EXISTS push_config(id TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS push_devices(id TEXT PRIMARY KEY,owner TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,permission TEXT NOT NULL,subscription TEXT,epoch INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS push_jobs(id TEXT PRIMARY KEY,device TEXT NOT NULL,semantic TEXT NOT NULL,epoch INTEGER NOT NULL,due INTEGER NOT NULL,status TEXT NOT NULL,lease INTEGER,tries INTEGER NOT NULL DEFAULT 0,body TEXT NOT NULL,reason TEXT);
   CREATE INDEX IF NOT EXISTS push_due ON push_jobs(status,due);
   CREATE INDEX IF NOT EXISTS push_semantic ON push_jobs(device,semantic);
   CREATE TABLE IF NOT EXISTS push_restore_epochs(device TEXT PRIMARY KEY,epoch INTEGER NOT NULL);
  `);
 }
 private one<T extends Record<string,SqlStorageValue>>(sql:string,...args:SqlStorageValue[]){return this.storage.sql.exec<T>(sql,...args).toArray()[0];}
 private currentEpoch(d:Device,snapshot:{reminderEpoch:number}){return (this.one<{epoch:number}>('SELECT epoch FROM push_restore_epochs WHERE device=?',d.id)?.epoch??0)===snapshot.reminderEpoch;}
 private async device(cookies:string):Promise<Device|undefined>{const token=tokenFrom(cookies);if(!/^[\w-]{43}$/.test(token))return;return this.one<Device>('SELECT * FROM push_devices WHERE token_hash=?',await digest(token));}
 private async keys(){
  if(this.keysPromise)return this.keysPromise;
  this.keysPromise=(async()=>{const existing=this.one<{body:string}>("SELECT body FROM push_config WHERE id='vapid'");if(existing)return JSON.parse(existing.body) as {publicKey:string;privateKey:string};
   const key=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
   const publicKey=Buffer.from(await crypto.subtle.exportKey('raw',key.publicKey)).toString('base64url'),privateKey=(await crypto.subtle.exportKey('jwk',key.privateKey)).d!;
   this.storage.sql.exec("INSERT OR IGNORE INTO push_config VALUES('vapid',?)",JSON.stringify({publicKey,privateKey}));return JSON.parse(this.one<{body:string}>("SELECT body FROM push_config WHERE id='vapid'")!.body) as {publicKey:string;privateKey:string};
  })().catch(e=>{this.keysPromise=null;throw e;});return this.keysPromise;
 }
 private async snapshot(owner:string){const snapshot=await new Store(this.db).snapshot(owner);const profile=validateProfile(snapshot.entities.find(e=>e.id==='profile'&&!e.deleted)?.data);return {...snapshot,profile};}
 async configure(owner:string,cookies:string){
  const keys=await this.keys();let device=await this.device(cookies);const headers:string[]=[];
  if(!device||device.owner!==owner){
   if(Number(this.one<{n:number}>('SELECT count(*) AS n FROM push_devices WHERE owner=?',owner)!.n)>=10)throw new HttpError(429,'device_limit');
   const token=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),id=crypto.randomUUID();
   this.storage.sql.exec("INSERT INTO push_devices(id,owner,token_hash,permission) VALUES(?,?,?,'default')",id,owner,await digest(token));
   headers.push(`${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000`);device=this.one<Device>('SELECT * FROM push_devices WHERE id=?',id);
  }
  return reply({publicKey:keys.publicKey,deviceId:device!.id},headers);
 }
 private async validSubscription(raw:unknown):Promise<Subscription>{
  if(!raw||typeof raw!=='object')throw new HttpError(400,'invalid_subscription');
  const value=raw as Subscription;
  try{
   const url=new URL(value.endpoint);if(url.protocol!=='https:'||url.username||url.password||url.port||value.endpoint.length>4096||!['web.push.apple.com','fcm.googleapis.com','updates.push.services.mozilla.com'].includes(url.hostname)&&!url.hostname.endsWith('.push.services.mozilla.com'))throw Error();
   if(!/^[\w-]{87}$/.test(value.keys.p256dh)||!/^[\w-]{22}$/.test(value.keys.auth))throw Error();
   const key=Buffer.from(value.keys.p256dh,'base64url');if(key[0]!==4)throw Error();await crypto.subtle.importKey('raw',key,{name:'ECDH',namedCurve:'P-256'},false,[]);
   return {endpoint:url.href,expirationTime:typeof value.expirationTime==='number'?value.expirationTime:null,keys:{p256dh:value.keys.p256dh,auth:value.keys.auth}};
  }catch{throw new HttpError(400,'invalid_subscription');}
 }
 async revoke(cookies:string,permission='denied'){
  const d=await this.device(cookies);if(!d)return;
  this.storage.transactionSync(()=>{this.storage.sql.exec('UPDATE push_devices SET permission=?,subscription=NULL,epoch=epoch+1 WHERE id=?',permission,d.id);this.storage.sql.exec(`UPDATE push_jobs SET status='cancelled',reason='permission' WHERE device=? AND status IN (${active})`,d.id);});
 }
 async gate(cookies:string,id:unknown){
  const d=await this.device(cookies);if(!d||d.permission!=='granted'||!d.subscription||typeof id!=='string')return reply({allowed:false});
  const job=this.one<Job>('SELECT * FROM push_jobs WHERE id=? AND device=?',id,d.id);if(!job||!['dispatching','accepted','uncertain'].includes(job.status)||job.epoch!==d.epoch)return reply({allowed:false});
  const now=new Date().toISOString(),reminder=JSON.parse(job.body) as QueueReminder,snapshot=await this.snapshot(d.owner);
  if(!this.currentEpoch(d,snapshot))return reply({allowed:false});
  const current=reminder.kind==='test'||deriveReminders(snapshot.entities,snapshot.profile).some(r=>r.semanticId===reminder.semanticId);
  return reply({allowed:current&&deliveryWindow(now,reminder.relevantUntil,snapshot.profile,studyEvents(snapshot.entities)).action==='send'});
 }
 async status(owner:string,cookies:string){
  const d=await this.device(cookies);if(!d||d.owner!==owner)return reply({permission:'default',subscribed:false,jobs:[]});
  if(!this.currentEpoch(d,await this.snapshot(owner)))return reply({deviceId:d.id,permission:'default',subscribed:false,jobs:[],reason:'restored'});
  const jobs=this.storage.sql.exec<{id:string;status:string;reason:string|null;due:number}>("SELECT id,status,reason,due FROM push_jobs WHERE device=? ORDER BY due DESC LIMIT 12",d.id).toArray();
  return reply({deviceId:d.id,permission:d.permission,subscribed:!!d.subscription,jobs,nextWake:await this.storage.getAlarm()});
 }
 async handle(owner:string,path:string,body:Record<string,unknown>,cookies:string):Promise<Reply>{
  if(path==='/api/push/config')return this.configure(owner,cookies);
  if(path==='/api/push/status')return this.status(owner,cookies);
  const d=await this.device(cookies);if(!d||d.owner!==owner)throw new HttpError(409,'device_required');
  if(path==='/api/push/subscribe'){
   const subscription=JSON.stringify(await this.validSubscription(body.subscription));
   const snapshot=await this.snapshot(owner);
   if(subscription!==d.subscription||d.permission!=='granted'||!this.currentEpoch(d,snapshot))this.storage.transactionSync(()=>{
    this.storage.sql.exec(`UPDATE push_jobs SET status='cancelled',reason='subscription-replaced' WHERE device=? AND status IN (${active})`,d.id);
    this.storage.sql.exec("UPDATE push_devices SET subscription=?,permission='granted',epoch=epoch+1 WHERE id=?",subscription,d.id);
    this.storage.sql.exec('INSERT INTO push_restore_epochs VALUES(?,?) ON CONFLICT(device) DO UPDATE SET epoch=excluded.epoch',d.id,snapshot.reminderEpoch);
   });
   await this.reconcile(owner);return this.status(owner,cookies);
  }
  if(path==='/api/push/unsubscribe'){await this.revoke(cookies,'default');return this.status(owner,cookies);}
  if(path==='/api/push/test'){
   if(d.permission!=='granted'||!d.subscription||!this.currentEpoch(d,await this.snapshot(owner)))throw new HttpError(409,'push_not_ready');
   if(this.one<{id:string}>(`SELECT id FROM push_jobs WHERE device=? AND semantic='test' AND status IN (${active})`,d.id))throw new HttpError(429,'test_pending');
   const now=Date.now(),due=now+30000,id='test:'+crypto.randomUUID();
   const reminder={id,semanticId:'test',entityId:'test',entityRevision:0,kind:'test',offset:0,due:new Date(due).toISOString(),relevantUntil:new Date(due+120000).toISOString(),title:'Проверка трекера',status:'queued'};
   this.storage.sql.exec("INSERT INTO push_jobs(id,device,semantic,epoch,due,status,body) VALUES(?,?,?,?,?,'queued',?)",id,d.id,'test',d.epoch,due,JSON.stringify(reminder));
   await armEarlier(this.storage,due);return reply({id,due:new Date(due).toISOString()});
  }
  throw new HttpError(404,'not_found');
 }
 async reconcile(owner:string):Promise<void>{
  if(this.reconciling){await this.reconciling;return this.reconcile(owner);}
  this.reconciling=this.applyLatest(owner).finally(()=>{this.reconciling=null;});return this.reconciling;
 }
 private async applyLatest(owner:string){
  for(let attempt=0;attempt<3;attempt++){
   const snapshot=await this.snapshot(owner),current=await this.db.prepare('SELECT revision FROM owners WHERE id=?').bind(owner).first<{revision:number}>();
   if(current?.revision!==snapshot.revision)continue;
   const reminders=deriveReminders(snapshot.entities,snapshot.profile),devices=this.storage.sql.exec<Device>("SELECT * FROM push_devices WHERE owner=? AND permission='granted' AND subscription IS NOT NULL",owner).toArray().filter(d=>this.currentEpoch(d,snapshot));
   this.storage.transactionSync(()=>{
    this.storage.sql.exec(`UPDATE push_jobs SET status='cancelled',reason='restored' WHERE status IN (${active}) AND device IN (SELECT id FROM push_devices WHERE owner=? AND coalesce((SELECT epoch FROM push_restore_epochs WHERE device=push_devices.id),0)<>?)`,owner,snapshot.reminderEpoch);
    const desired=new Set<string>();
    for(const d of devices)for(const r of reminders){
     const id=r.id+':'+d.id+':'+d.epoch;
     const delivered=this.one<{id:string}>(`SELECT id FROM push_jobs WHERE device=? AND semantic=? AND status IN (${terminal})`,d.id,r.semanticId);
     if(delivered||Date.parse(r.relevantUntil)<=Date.now())continue;
     const pending=this.one<Job>(`SELECT * FROM push_jobs WHERE device=? AND epoch=? AND semantic=? AND status IN (${active}) ORDER BY due LIMIT 1`,d.id,d.epoch,r.semanticId);
     if(pending){desired.add(pending.id);this.storage.sql.exec('UPDATE push_jobs SET body=? WHERE id=?',JSON.stringify(r),pending.id);continue;}
     desired.add(id);
     const missed=Date.parse(r.due)<Date.now()-60000;
     this.storage.sql.exec('INSERT OR IGNORE INTO push_jobs(id,device,semantic,epoch,due,status,body,reason) VALUES(?,?,?,?,?,?,?,?)',id,d.id,r.semanticId,d.epoch,Date.parse(r.due),missed?'skipped':'queued',JSON.stringify(r),missed?'missed-before-connection':null);
    }
    for(const job of this.storage.sql.exec<Job>(`SELECT * FROM push_jobs WHERE status IN ('queued','preparing')`).toArray())if(job.semantic!=='test'&&!desired.has(job.id))this.storage.sql.exec("UPDATE push_jobs SET status='cancelled',reason='source-changed' WHERE id=?",job.id);
    this.storage.sql.exec("INSERT INTO push_config VALUES('cursor',?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",String(snapshot.revision));
   });
   await this.db.prepare('UPDATE reminder_outbox SET applied_at=? WHERE owner_id=? AND revision<=? AND applied_at IS NULL').bind(Date.now(),owner,snapshot.revision).run();return;
  }
  throw Error('reminder_snapshot_changed');
 }
 async prepareReminderDelivery(id:string):Promise<{ready:boolean;payload?:Awaited<ReturnType<typeof buildPushPayload>>}>{
  const job=this.one<Job>('SELECT * FROM push_jobs WHERE id=?',id);if(!job||job.status!=='preparing')return {ready:false};
  const d=this.one<Device>('SELECT * FROM push_devices WHERE id=?',job.device);if(!d||!d.subscription||d.permission!=='granted'||d.epoch!==job.epoch)return {ready:false};
  const reminder=JSON.parse(job.body),snapshot=await this.snapshot(d.owner),policy=deliveryWindow(new Date().toISOString(),reminder.relevantUntil,snapshot.profile,studyEvents(snapshot.entities));
  if(!this.currentEpoch(d,snapshot))return {ready:false};
  if(policy.action!=='send')return {ready:false};
  const payload=await buildPushPayload({data:{title:reminder.title,body:reminder.kind==='homework'?'Приближается срок домашнего задания.':reminder.kind==='attempt'?'Приближается запланированный старт попытки.':'Пора перейти к запланированному делу.',jobId:id,expiresAt:policy.expiresAt,url:'/'},options:{ttl:policy.ttl,urgency:'normal'}},JSON.parse(d.subscription),{...await this.keys(),subject:this.origin+'/'});
  return {ready:true,payload};
 }
 async dispatchDue(now=new Date().toISOString()):Promise<{accepted:number;deferred:number;failed:number}>{
  const clock=Date.parse(now),result={accepted:0,deferred:0,failed:0};
  this.storage.sql.exec("UPDATE push_jobs SET status='queued',lease=NULL,reason='recovered-preparation' WHERE status='preparing' AND lease<=?",clock);
  this.storage.sql.exec("UPDATE push_jobs SET status='uncertain',reason='interrupted-send' WHERE status='dispatching' AND lease<=?",clock);
  const jobs=this.storage.sql.exec<Job>("SELECT * FROM push_jobs WHERE status='queued' AND due<=? ORDER BY due LIMIT 4",clock).toArray();
  for(const job of jobs){
   const d=this.one<Device>('SELECT * FROM push_devices WHERE id=?',job.device);if(!d||!d.subscription||d.permission!=='granted'||d.epoch!==job.epoch){this.storage.sql.exec("UPDATE push_jobs SET status='cancelled',reason='permission' WHERE id=?",job.id);continue;}
   const reminder=JSON.parse(job.body),snapshot=await this.snapshot(d.owner),policy=deliveryWindow(new Date().toISOString(),reminder.relevantUntil,snapshot.profile,studyEvents(snapshot.entities));
   if(!this.currentEpoch(d,snapshot)){this.storage.sql.exec("UPDATE push_jobs SET status='cancelled',reason='restored' WHERE id=?",job.id);continue;}
   if(policy.action==='skip'){this.storage.sql.exec("UPDATE push_jobs SET status='skipped',reason='expired' WHERE id=?",job.id);continue;}
   if(policy.action==='defer'){this.storage.sql.exec("UPDATE push_jobs SET due=?,reason='quiet' WHERE id=?",Date.parse(policy.next),job.id);result.deferred++;continue;}
   if(!this.one<{id:string}>("UPDATE push_jobs SET status='preparing',lease=?,tries=tries+1 WHERE id=? AND status='queued' RETURNING id",Date.now()+30000,job.id))continue;
   await armEarlier(this.storage,Date.now()+30000);
   try{
    const prepared=await this.prepareReminderDelivery(job.id);await this.reconcile(d.owner);
    const latest=await this.snapshot(d.owner),revision=await this.db.prepare('SELECT revision,coalesce((SELECT epoch FROM owner_restore_state WHERE owner_id=owners.id),0) AS reminder_epoch FROM owners WHERE id=?').bind(d.owner).first<{revision:number;reminder_epoch:number}>();
    // Read local permission/job state only after the final external await.
    const fresh=this.one<Job>('SELECT * FROM push_jobs WHERE id=?',job.id),device=this.one<Device>('SELECT * FROM push_devices WHERE id=?',d.id);
    const valid=reminder.kind==='test'||deriveReminders(latest.entities,latest.profile).some(r=>r.semanticId===reminder.semanticId);
    const allowed=deliveryWindow(new Date().toISOString(),reminder.relevantUntil,latest.profile,studyEvents(latest.entities));
    if(!valid||fresh?.status!=='preparing'||device?.epoch!==job.epoch||device.permission!=='granted'||!this.currentEpoch(device,{reminderEpoch:revision?.reminder_epoch??-1})){
     this.storage.sql.exec("UPDATE push_jobs SET status='cancelled',reason='changed-before-send' WHERE id=? AND status='preparing'",job.id);continue;
    }
    if(revision?.revision!==latest.revision){this.storage.sql.exec("UPDATE push_jobs SET status='queued',due=?,lease=NULL,reason='revision-changed' WHERE id=? AND status='preparing'",Date.now()+1000,job.id);continue;}
    if(allowed.action==='defer'){this.storage.sql.exec("UPDATE push_jobs SET status='queued',due=?,lease=NULL,reason='quiet' WHERE id=? AND status='preparing'",Date.parse(allowed.next),job.id);result.deferred++;continue;}
    if(allowed.action==='skip'){this.storage.sql.exec("UPDATE push_jobs SET status='skipped',reason='expired' WHERE id=? AND status='preparing'",job.id);continue;}
    if(!prepared.ready||!prepared.payload){this.storage.sql.exec("UPDATE push_jobs SET status='queued',due=?,lease=NULL,reason='preparation-recheck' WHERE id=? AND status='preparing'",Date.now()+1000,job.id);continue;}
    // No await between final local validation, durable claim and starting fetch.
    if(!this.one<{id:string}>("UPDATE push_jobs SET status='dispatching',lease=? WHERE id=? AND status='preparing' AND epoch=? RETURNING id",Date.now()+30000,job.id,device.epoch))continue;
    let response:Response;try{response=await fetch(JSON.parse(device.subscription!).endpoint,{...prepared.payload,redirect:'manual',signal:AbortSignal.timeout(10000)});}catch{this.storage.sql.exec("UPDATE push_jobs SET status='uncertain',reason='network-unknown' WHERE id=?",job.id);result.failed++;continue;}
    if(response.ok){this.storage.sql.exec("UPDATE push_jobs SET status='accepted',reason=NULL,lease=NULL WHERE id=? AND status='dispatching'",job.id);result.accepted++;}
    else if(response.status===404||response.status===410){await this.removeExpired(d.id,device.epoch,device.subscription!);result.failed++;}
    else if((response.status===429||response.status>=500)&&job.tries<2){this.storage.sql.exec("UPDATE push_jobs SET status='queued',due=?,lease=NULL,reason='temporary-provider' WHERE id=? AND status='dispatching'",Date.now()+10000*(job.tries+1),job.id);result.deferred++;}
    else{this.storage.sql.exec("UPDATE push_jobs SET status='failed',reason=? WHERE id=? AND status='dispatching'",'provider-'+response.status,job.id);result.failed++;}
   }catch{this.storage.sql.exec("UPDATE push_jobs SET status='failed',reason='preparation' WHERE id=? AND status='preparing'",job.id);result.failed++;}
  }
  return result;
 }
 private async removeExpired(device:string,epoch:number,subscription:string){this.storage.transactionSync(()=>{if(!this.one<{id:string}>("UPDATE push_devices SET subscription=NULL,permission='default',epoch=epoch+1 WHERE id=? AND epoch=? AND subscription=? RETURNING id",device,epoch,subscription))return;this.storage.sql.exec(`UPDATE push_jobs SET status='cancelled',reason='subscription-expired' WHERE device=? AND epoch=? AND status IN (${active})`,device,epoch);});}
 nextDue(){const row=this.one<{at:number|null}>("SELECT min(CASE WHEN status='queued' THEN due ELSE lease END) AS at FROM push_jobs WHERE status IN ('queued','preparing','dispatching')");return row?.at??null;}
}
