import {DurableObject} from 'cloudflare:workers';
import {AuthService,HttpError,requireCookieOwner,type Reply} from './auth';
import {Store} from './store';
import {RestoreService} from './restore';
import {StudyService} from './study-source';
import {OlympiadService} from './olympiad-source';
import {PushService} from './push';
import {armEarlier} from './alarms';
export class OwnerService extends DurableObject<Env>{
  private olympiadService:OlympiadService|undefined;
  protected olympiads(){return this.olympiadService??=new OlympiadService(this.env.DB,this.ctx.storage);}
  private studyService:StudyService|undefined;
  private pushService:PushService|undefined;
  private study(){return this.studyService??=new StudyService(this.env.DB,this.ctx.storage);}
  private push(){return this.pushService??=new PushService(this.env.DB,this.ctx.storage,this.env.APP_ORIGIN);}
  private async reschedule(){
    const generation=await this.ctx.storage.get<number>('alarm:generation')||0;
    const pending=await this.env.DB.prepare('SELECT revision FROM reminder_outbox WHERE applied_at IS NULL LIMIT 1').first();
    await this.ctx.storage.transaction(async tx=>{
      if((await tx.get<number>('alarm:generation')||0)!==generation)return;
      const study=await tx.get<number>('study:next'),push=this.push().nextDue();
      const next=Math.min(study??Infinity,push??Infinity,pending?Date.now()+30000:Infinity);
      if(Number.isFinite(next))await tx.setAlarm(Math.max(Date.now()+100,next));else await tx.deleteAlarm();
    });
  }
  async recover(){
    // A persistent wake exists before any D1→DO handoff or external I/O.
    await armEarlier(this.ctx.storage,Date.now()+30000);
    const owner=await this.env.DB.prepare('SELECT id FROM owners LIMIT 1').first<{id:string}>();if(!owner){await this.reschedule();return;}
    try{await this.push().reconcile(owner.id);await this.push().dispatchDue();await this.study().alarm();await this.push().reconcile(owner.id);}
    finally{await this.reschedule();}
  }
  async alarm(){await this.recover();}
  async handle(method:string,path:string,text:string,cookies:string,search:string):Promise<Reply>{
    try{
      let body:Record<string,unknown>={};
      if(text){try{const parsed=JSON.parse(text);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error();body=parsed;}catch{throw new HttpError(400,'invalid_json');}}
      if(method==='POST'&&path==='/api/push/permission'){
        if(!['denied','default'].includes(String(body.permission)))throw new HttpError(400,'invalid_permission');
        await this.push().revoke(cookies,String(body.permission));return {status:200,body:JSON.stringify({ok:true})};
      }
      if(method==='POST'&&path==='/api/push/gate')return await this.push().gate(cookies,body.id);
      if(method==='POST'&&path==='/auth/logout')await this.push().revoke(cookies,'default');
      const auth=await new AuthService(this.env).handle(path,method,body,cookies);if(auth)return auth;
      const owner=await requireCookieOwner(cookies,this.env.DB);
      if(method==='POST')await armEarlier(this.ctx.storage,Date.now()+30000);
      if(path.startsWith('/api/push/')){
        if(method==='GET'&&!['/api/push/config','/api/push/status'].includes(path)||method==='POST'&&['/api/push/config','/api/push/status'].includes(path))throw new HttpError(405,'method_not_allowed');
        const result=await this.push().handle(owner.ownerId,path,body,cookies);await this.reschedule();return result;
      }
      if(method==='POST'&&path==='/api/olympiads/refresh'){const result=await this.olympiads().refresh(owner.ownerId,body);await this.push().reconcile(owner.ownerId);await this.reschedule();return result;}
      if(method==='GET'&&path==='/api/study/status')return {status:200,body:JSON.stringify(await this.study().status(owner.ownerId))};
      if(method==='POST'&&path.startsWith('/api/study/')){
        const result=await this.study().handle(owner.ownerId,path,body);await this.push().reconcile(owner.ownerId);await this.reschedule();return result;
      }
      const store=new Store(this.env.DB);
      if(path.startsWith('/api/restore/')){
        if((path==='/api/restore/status')!==(method==='GET'))throw new HttpError(405,'method_not_allowed');
        const result=await new RestoreService(this.env.DB,this.ctx.storage).handle(owner.ownerId,path,body);await this.push().reconcile(owner.ownerId);await this.reschedule();return result;
      }
      if(method==='POST'&&path==='/api/commit'){
        const committed=await store.commit(owner.ownerId,body);await this.push().reconcile(owner.ownerId);await this.reschedule();return {status:committed.ok?200:409,body:JSON.stringify(committed)};
      }
      if(method==='GET'&&path==='/api/snapshot')return {status:200,body:JSON.stringify(await store.snapshot(owner.ownerId))};
      if(method==='GET'&&path==='/api/changes'){
        const raw=new URLSearchParams(search).get('cursor');if(raw===null||!/^\d+$/.test(raw))throw new HttpError(400,'invalid_cursor');
        return {status:200,body:JSON.stringify(await store.changesSince(owner.ownerId,Number(raw)))};
      }
      if(method==='GET'&&path==='/api/profile'){
        const p=await this.env.DB.prepare("SELECT body FROM entities WHERE owner_id=? AND id='profile' AND deleted=0").bind(owner.ownerId).first<{body:string}>();
        return {status:200,body:JSON.stringify({profile:p?JSON.parse(p.body):null})};
      }
      return {status:404,body:JSON.stringify({error:'not_found'})};
    }catch(error){
      if(error instanceof HttpError)return {status:error.status,body:JSON.stringify({error:error.code})};
      console.error(JSON.stringify({event:'request_failed',path,status:500}));return {status:500,body:JSON.stringify({error:'temporarily_unavailable'})};
    }
  }
}
