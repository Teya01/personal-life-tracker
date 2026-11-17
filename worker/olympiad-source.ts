import type {Entity,Profile} from '../src/domain/contracts';
import {catalog as bundled,directionFingerprint,type Catalog} from '../src/features/olympiads/catalog';
import {parseOfficial,officialUrl} from '../src/features/olympiads/source';
import {attemptId,workId,row,mergeEntities} from '../src/features/olympiads/model';
import {object,preparePlan,readPlan} from '../src/features/planner/persistence';
import {validateProfile} from '../src/domain/profile';
import {Store} from './store';
import {HttpError,type Reply} from './auth';
async function download(url:string,pdf=false):Promise<Uint8Array<ArrayBuffer>>{
 const allowed=pdf?officialUrl(url,true):url;
 if(!pdf&&!['https://yandex.ru/profi/first_stage','https://yandex.ru/profi/first_stage/timetable'].includes(allowed))throw Error('source_structure');
 const response=await fetch(allowed,{credentials:'omit',redirect:'manual',headers:{accept:pdf?'application/pdf':'text/html'},signal:AbortSignal.timeout(15000)});
 if(!response.ok||!response.body)throw Error('source_unavailable');
 if(!pdf&&!response.headers.get('content-type')?.includes('text/html'))throw Error('source_structure');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{while(true){const value=await reader.read();if(value.done)break;size+=value.value.byteLength;if(size>2097152){await reader.cancel();throw Error('source_too_large');}chunks.push(value.value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}if(pdf&&new TextDecoder().decode(bytes.slice(0,4))!=='%PDF')throw Error('source_structure');return bytes;
}
export class OlympiadService{
 private inFlight:Promise<Reply>|null=null;
 constructor(private db:D1Database,private storage:DurableObjectStorage,private reference:Catalog=bundled){}
 private async status(ownerId:string){return object((await new Store(this.db).snapshot(ownerId)).entities.find(e=>e.id==='olympiad-source')?.data||{});}
 private async apply(ownerId:string,value:Catalog|null,error:string|null,at:string){
  const store=new Store(this.db);
  for(let retry=0;retry<3;retry++){
   const snapshot=await store.snapshot(ownerId),previous=object(snapshot.entities.find(e=>e.id==='olympiad-source')?.data||{}),changes:Entity[]=[];
   changes.push(row('olympiad-source','olympiad-source',{...previous,status:error?['materials_changed','source_duration_changed','source_season'].includes(error)?'review':'error':'verified',lastAttempt:at,lastSuccessful:value?at:previous.lastSuccessful||null,error,sourceUrl:this.reference.timetableUrl}));
   if(value){
    changes.push(row('olympiad-catalog','olympiad-catalog',value));
    for(const d of value.directions){
     const prior=snapshot.entities.find(e=>e.id===attemptId(d.id));
     if(!prior)changes.push(row(attemptId(d.id),'olympiad-attempt',{olympiadId:d.id,season:value.season,title:d.name,participation:'not-started',status:'none',confirmedAt:'2026-11-16'}));
     else if(!prior.deleted&&object(prior.data).status==='planned'&&object(prior.data).catalogFingerprint!==directionFingerprint(d)){
      changes.push({...prior,data:{...object(prior.data),status:'needs-review',reviewReason:'Обновилось официальное расписание или материалы. Сверь плановый старт.'}});
      const task=snapshot.entities.find(e=>e.id===workId(d.id)&&!e.deleted);if(task)changes.push({...task,data:{...object(task.data),blockedReason:'not-applicable'}});
     }
    }
    const techId='olympiad-tech-check:2026-27';
    if(!snapshot.entities.some(e=>e.id===techId))changes.push(row(techId,'task',{id:techId,title:'Проверить компьютер, вход в кабинет и памятку олимпиады',minutes:20,remaining:20,priority:3,deadline:null,splittable:false,minBlock:20,dependsOn:[],state:'todo',category:'personal',balanceAreaId:'growth',url:value.checklistUrl}));
   }
   if(error&&['materials_changed','source_duration_changed','source_season'].includes(error)){
    for(const attempt of snapshot.entities.filter(e=>e.kind==='olympiad-attempt'&&!e.deleted&&object(e.data).status==='planned')){
     const d=object(attempt.data);changes.push({...attempt,data:{...d,status:'needs-review',reviewReason:'Изменились официальные материалы. Нужна повторная сверка.'}});
     const task=snapshot.entities.find(e=>e.id===d.taskId&&!e.deleted);if(task)changes.push({...task,data:{...object(task.data),blockedReason:'not-applicable'}});
    }
   }
   const plan=readPlan(snapshot.entities);if(plan&&changes.some(e=>e.kind==='task')){
    const profile=validateProfile(snapshot.entities.find(e=>e.id==='profile')?.data) as Profile;
    changes.push(...preparePlan(mergeEntities(snapshot.entities,changes),profile,new Date().toISOString(),plan.weekStart,'olympiad-source'));
   }
   const result=await store.commit(ownerId,{opId:'olympiad-source:'+crypto.randomUUID(),baseRevision:snapshot.revision,changes});if(result.ok)return;
  }
  throw new HttpError(409,'olympiads_changed');
 }
 async refresh(ownerId:string,body:Record<string,unknown>):Promise<Reply>{
  if(Object.keys(body).length)throw new HttpError(400,'invalid_olympiad_request');
  if(this.inFlight)return this.inFlight;const last=await this.storage.get<number>('olympiads:lastAttempt')||0;
  if(this.inFlight)return this.inFlight;
  const reply=async():Promise<Reply>=>({status:200,body:JSON.stringify(await this.status(ownerId))});
  if(Date.now()-last<60000)return reply();
  this.inFlight=(async()=>{
   const at=new Date().toISOString();await this.storage.put('olympiads:lastAttempt',Date.now());
   try{
    const [times,materials]=await Promise.all([download(this.reference.timetableUrl),download(this.reference.materialsUrl)]);
    const parsed=parseOfficial(new TextDecoder().decode(times),new TextDecoder().decode(materials),this.reference,at);
    // Hash verification binds refreshed metadata to the specifications actually reviewed for this build.
    await Promise.all(parsed.directions.map(async d=>{const bytes=await download(d.specification.url,true),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');if(hash!==d.specification.sha256)throw Error('materials_changed');}));
    await this.apply(ownerId,parsed,null,at);
   }catch(error){if(error instanceof HttpError)throw error;const code=error instanceof Error&&['source_structure','source_too_large','source_duration_changed','source_season','materials_changed'].includes(error.message)?error.message:'source_unavailable';await this.apply(ownerId,null,code,at);}
   return reply();
  })().finally(()=>{this.inFlight=null;});return this.inFlight;
 }
}
