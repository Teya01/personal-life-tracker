import type {Entity,Json,Profile,SourceEvent} from '../src/domain/contracts';
import {validateProfile} from '../src/domain/profile';
import {parseStudy,parseCsvStudy} from '../src/features/study/parse';
import {reconcileStudy,sourceFingerprint} from '../src/features/study/merge';
import {BOOK_ID,STUDY_URL,safeLink,type StudyParsed,type Homework} from '../src/features/study/types';
import {object,preparePlan,readPlan} from '../src/features/planner/persistence';
import {initialStudyState} from './initial-study-state';
import {HttpError,type Reply} from './auth';
import {Store} from './store';
import {Temporal} from '@js-temporal/polyfill';
import {armEarlier} from './alarms';

const HOUR=3600000;
const urls=['0','1610240192'].map(gid=>`https://docs.google.com/spreadsheets/d/${BOOK_ID}/htmlview/sheet?headers=false&gid=${gid}`);
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Json;
const row=(id:string,kind:string,data:unknown):Entity=>({id,kind,revision:0,deleted:false,data:json(data)});
const get=(entities:Entity[],id:string)=>entities.find(e=>e.id===id&&!e.deleted);
function equal(a:Json,b:Json){
  const clean=(value:Json):Json=>Array.isArray(value)?value.map(clean):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().filter(k=>k!=='checkedAt').map(k=>[k,clean(value[k])])):value;
  return JSON.stringify(clean(a))===JSON.stringify(clean(b));
}
async function fetchSheet(url:string):Promise<string>{
  const response=await fetch(url,{redirect:'manual',credentials:'omit',headers:{accept:'text/html'},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('source_unavailable');if(!response.headers.get('content-type')?.includes('text/html'))throw Error('source_structure');
  if(!response.body)throw Error('source_structure');const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text='';
  try{while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>1048576){await reader.cancel();throw Error('source_too_large');}text+=decoder.decode(part.value,{stream:true});}}finally{reader.releaseLock();}
  return text+decoder.decode();
}
export class StudyService{
  private inFlight:Promise<unknown>|null=null;
  constructor(private db:D1Database,private storage:DurableObjectStorage){}
  private async save(ownerId:string,build:(entities:Entity[],profile:Profile)=>Entity[],expected?:number){
    const store=new Store(this.db);
    for(let attempt=0;attempt<3;attempt++){
      const snapshot=await store.snapshot(ownerId);if(expected!==undefined&&snapshot.revision!==expected)throw new HttpError(409,'study_changed');
      const profile=validateProfile(get(snapshot.entities,'profile')?.data),next=build(snapshot.entities,profile);
      let changes=next.filter(e=>{const before=snapshot.entities.find(p=>p.id===e.id);return !before||before.deleted!==e.deleted||!equal(before.data,e.data);});
      const previous=readPlan(snapshot.entities);
      if(previous&&changes.some(e=>['source-event','homework','task'].includes(e.kind))){
        const planned=preparePlan(next,profile,new Date().toISOString(),previous.weekStart,'study-update');changes=[...new Map([...changes,...planned].map(e=>[e.id,e])).values()];
      }
      if(!changes.length)return;
      // Only this trusted import path may exceed the public 100-entity limit.
      const result=await store.commit(ownerId,{opId:'study:'+crypto.randomUUID(),baseRevision:snapshot.revision,changes},500);
      if(result.ok)return;if(expected!==undefined)throw new HttpError(409,'study_changed');
    }
    throw new HttpError(409,'study_changed');
  }
  async status(ownerId:string):Promise<Record<string,Json>>{return {...object((await new Store(this.db).snapshot(ownerId)).entities.find(e=>e.id==='study-status')?.data||{}),nextCheck:await this.storage.getAlarm()};}
  private groups(entities:Entity[]){const settings=object(get(entities,'study-settings')?.data||{}),raw=object(settings.groups);return Object.fromEntries(Object.entries(raw).filter(([,value])=>Number.isInteger(value)&&Number(value)>0&&Number(value)<100).map(([key,value])=>[key,Number(value)]));}
  private async apply(ownerId:string,parsed:StudyParsed,mode:string){
    if(!parsed.recognized||!parsed.events.length)throw new HttpError(422,'source_structure');
    const checkedAt=new Date().toISOString();
    await this.save(ownerId,(previous,profile)=>{
      const seeded=initialStudyState(parsed,previous),next=reconcileStudy(previous,seeded,profile,checkedAt,this.groups(previous));
      const prior=object(get(previous,'study-status')?.data||{});
      const describe=(e:Entity)=>{const d=object(e.data);return e.kind==='source-event'?`${d.date} ${d.starts}–${d.ends} МСК`:dateMoscow(String(d.officialDeadline));};
      const changed=next.filter(e=>['source-event','homework'].includes(e.kind)&&!e.deleted).flatMap(e=>{const before=previous.find(p=>p.id===e.id);return before&&describe(before)!==describe(e)?[{id:e.id,subject:object(e.data).subject,before:describe(before),after:describe(e),at:checkedAt}]:[];});
      const recentChanges=[...changed,...(Array.isArray(prior.recentChanges)?prior.recentChanges:[])].slice(0,20);
      const status={...prior,mode,sourceUrl:STUDY_URL,lastAttempt:checkedAt,lastSuccessful:checkedAt,error:null,issues:parsed.issues,recentChanges,eventsCount:parsed.events.filter(e=>e.group===null||e.group===(this.groups(previous)[e.subject]??profile.study.group)).length,homeworkCount:parsed.homework.length};
      // Source snapshot and its derived records share one D1 transaction/CAS.
      // Failed writes and object eviction cannot expose an uncommitted source.
      return [...next.filter(e=>!['study-status','study-snapshot'].includes(e.id)),row('study-status','study-status',status),row('study-snapshot','study-snapshot',parsed)];
    });
  }
  private async nextAlarm(){const next=await this.storage.get<number>('study:next');if(next)await armEarlier(this.storage,next);}
  async refresh(ownerId:string,reason='manual'){
    if(this.inFlight)return this.inFlight;
    const now=Date.now(),last=await this.storage.get<number>('study:lastAttempt')||0;
    if(this.inFlight)return this.inFlight;
    if(now-last<(reason==='manual'?60000:HOUR))return this.status(ownerId);
    this.inFlight=(async()=>{
      await this.storage.put({'study:lastAttempt':now,'study:next':now+HOUR});await this.nextAlarm();
      try{
        const schedule=await fetchSheet(urls[0]),deadlines=await fetchSheet(urls[1]);
        const a=parseStudy(schedule,{tab:'schedule',checkedAt:new Date(now).toISOString()}),b=parseStudy(deadlines,{tab:'deadlines',checkedAt:new Date(now).toISOString()});
        if(!a.recognized||!b.recognized)throw Error('source_structure');
        await this.apply(ownerId,{events:a.events,homework:b.homework,issues:[...a.issues,...b.issues],recognized:true},'remote');
      }catch(error){
        const code=error instanceof Error&&['source_structure','source_too_large'].includes(error.message)?error.message:'source_unavailable';
        await this.save(ownerId,previous=>[...previous.filter(e=>e.id!=='study-status'),row('study-status','study-status',{...object(get(previous,'study-status')?.data||{}),mode:'remote',sourceUrl:STUDY_URL,lastAttempt:new Date(now).toISOString(),error:code})]);
      }finally{await this.nextAlarm();}
      return this.status(ownerId);
    })().finally(()=>{this.inFlight=null;});return this.inFlight;
  }
  async alarm(){
    const due=await this.storage.get<number>('study:next');if(!due||Date.now()<due)return;
    const owner=await this.db.prepare('SELECT id FROM owners LIMIT 1').first<{id:string}>();if(!owner)return;
    try{await this.refresh(owner.id,'alarm');}finally{await this.nextAlarm();}
  }
  async handle(ownerId:string,path:string,body:Record<string,unknown>):Promise<Reply>{
    const now=new Date().toISOString();
    if(path==='/api/study/refresh'){
      if(Object.keys(body).some(k=>k!=='reason')||body.reason!==undefined&&!['open','manual'].includes(String(body.reason)))throw new HttpError(400,'invalid_source');
      return {status:200,body:JSON.stringify(await this.refresh(ownerId,String(body.reason||'manual')))};
    }
    if(path==='/api/study/import'){
      if(!['html','csv'].includes(String(body.format))||typeof body.schedule!=='string'||typeof body.deadlines!=='string')throw new HttpError(400,'invalid_import');
      const parser=body.format==='csv'?parseCsvStudy:parseStudy;
      const a=parser(body.schedule,{tab:'schedule',checkedAt:now}),b=parser(body.deadlines,{tab:'deadlines',checkedAt:now});
      if(!a.recognized||!b.recognized)throw new HttpError(422,'source_structure');
      const mode=(await this.status(ownerId)).mode==='remote'?'remote':'manual';
      await this.apply(ownerId,{events:a.events,homework:b.homework,issues:[...a.issues,...b.issues],recognized:true},mode);
      return {status:200,body:JSON.stringify(await this.status(ownerId))};
    }
    if(!Number.isSafeInteger(body.baseRevision))throw new HttpError(400,'revision_required');
    await this.save(ownerId,(previous,profile)=>{
      const cached=get(previous,'study-snapshot')?.data as StudyParsed|undefined;
      if(!cached?.recognized||!Array.isArray(cached.events)||!Array.isArray(cached.homework))throw new HttpError(409,'source_missing');
      let edited=previous.map(e=>({...e}));const target=get(edited,String(body.sourceId));
      if(path==='/api/study/homework'){
        if(target?.kind!=='homework'||!['submitted','not-submitted','not-applicable'].includes(String(body.status)))throw new HttpError(400,'invalid_homework');
        const data:Record<string,Json>={...object(target.data),submitted:body.status==='submitted',notApplicable:body.status==='not-applicable'};
        if(body.remainingMinutes!==undefined){if(!Number.isSafeInteger(body.remainingMinutes)||Number(body.remainingMinutes)<0||Number(body.remainingMinutes)>10080)throw new HttpError(400,'invalid_estimate');data.remainingMinutes=Number(body.remainingMinutes);}
        if(body.progressPercent!==undefined){if(!Number.isInteger(body.progressPercent)||Number(body.progressPercent)<0||Number(body.progressPercent)>100)throw new HttpError(400,'invalid_progress');data.progressPercent=Number(body.progressPercent);}
        if(body.teamReady!==undefined){if(typeof body.teamReady!=='boolean')throw new HttpError(400,'invalid_team');data.teamReady=body.teamReady;}
        if(body.prerequisite!==undefined){if(typeof body.prerequisite!=='string'||body.prerequisite&&!get(previous,body.prerequisite))throw new HttpError(400,'invalid_prerequisite');data.prerequisites=body.prerequisite?[body.prerequisite]:[];}
        target.data=json(data);
        if(body.remainingMinutes!==undefined&&body.status==='not-submitted'){
          let active=edited.filter(e=>e.kind==='task'&&object(object(e.data).sourceRef).id===target.id&&/:(read|work|check|submit|complete)$/.test(e.id)&&!['done','submitted'].includes(String(object(e.data).state)));
          if(!active.length)active=edited.filter(e=>e.kind==='task'&&object(object(e.data).sourceRef).id===target.id&&/:(read|work|check|submit|complete)$/.test(e.id));
          const total=active.reduce((n,e)=>n+Number(object(e.data).remaining||1),0);let remaining=Number(body.remainingMinutes);
          active.forEach((e,i)=>{const old=object(e.data),take=i===active.length-1?remaining:Math.min(remaining,Math.round(Number(body.remainingMinutes)*Number(old.remaining||1)/total));remaining-=take;e.data=json({...old,remaining:take,state:take?'todo':'done'});});
        }
      }else if(path==='/api/study/recording'){
        if(target?.kind!=='source-event'||object(target.data).kind!=='lecture'||body.completed!==true&&(typeof body.url!=='string'||!safeLink(body.url)))throw new HttpError(400,'invalid_recording');
        const recording=typeof body.url==='string'&&body.url?safeLink(body.url):object(target.data).recordingUrl||null;
        target.data=json({...object(target.data),recordingUrl:recording,recordingOverride:true});
        const task=get(edited,'replay:'+target.id);if(task){
          const data:Record<string,Json>={...object(task.data),recordingUrl:recording,recordingOverride:true};
          if(body.date!==undefined){try{if(typeof body.date!=='string')throw Error();data.rescheduledDate=Temporal.PlainDate.from(body.date,{overflow:'reject'}).toString();}catch{throw new HttpError(400,'invalid_date');}}
          if(body.remainingMinutes!==undefined){if(!Number.isSafeInteger(body.remainingMinutes)||Number(body.remainingMinutes)<0||Number(body.remainingMinutes)>10080)throw new HttpError(400,'invalid_estimate');data.remaining=Number(body.remainingMinutes);data.reviewedMinutes=Number(data.minutes);}
          if(body.notes!==undefined){if(typeof body.notes!=='string'||body.notes.length>10000)throw new HttpError(400,'invalid_notes');data.notes=body.notes;}
          if(body.completed===true){data.state='done';data.remaining=0;}
          task.data=json(data);
        }
      }else if(path==='/api/study/groups'){
        if(typeof body.subject!=='string'||!Number.isInteger(body.group)||Number(body.group)<1||Number(body.group)>99)throw new HttpError(400,'invalid_group');
        const groups={...this.groups(edited),[body.subject]:Number(body.group)};edited=[...edited.filter(e=>e.id!=='study-settings'),row('study-settings','study-settings',{groups})];
      }else if(path==='/api/study/review'){
        if(!target||!['source-event','homework'].includes(target.kind)||!['accept','keep','remove'].includes(String(body.choice)))throw new HttpError(400,'invalid_review');
        const data=object(target.data);if(body.choice==='remove')target.deleted=true;
        else if(body.choice==='accept')target.data=json({...data,...object(data.proposed||{}),sourceReview:false,inactiveSource:false,proposed:null,ignoredSourceFingerprint:null});
        else target.data=json({...data,sourceReview:false,ignoreMissing:true,proposed:null,...(data.proposed?{ignoredSourceFingerprint:sourceFingerprint(object(data.proposed))}:{})});
      }else throw new HttpError(404,'not_found');
      return reconcileStudy(edited,cached,profile,now,this.groups(edited));
    },Number(body.baseRevision));
    return {status:200,body:JSON.stringify({ok:true})};
  }
}
function dateMoscow(instant:string){return new Date(instant).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК';}
