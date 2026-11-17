// Test-only runtime wrapper. No test routes or overrides enter the app bundle.
export {default} from '../../worker/index';
import {OwnerService as AppOwnerService} from '../../worker/OwnerService';
import {Store} from '../../worker/store';
export class OwnerService extends AppOwnerService{
 private started:Promise<void>|undefined;
 private release:()=>void=()=>{};
 pauseSigning(){
  let signal:()=>void=()=>{};this.started=new Promise<void>(resolve=>{signal=resolve;});
  const waiting=new Promise<void>(resolve=>{this.release=resolve;}),original=crypto.subtle.sign.bind(crypto.subtle);
  crypto.subtle.sign=(algorithm,key,data)=>{crypto.subtle.sign=original;signal();return waiting.then(()=>original(algorithm,key,data));};
 }
 async waitForSigning(){await this.started;}
 releaseSigning(){this.release();}
 async waitForPause(){await this.started;}
 pauseFinalSnapshot(){
  let signal:()=>void=()=>{};this.started=new Promise<void>(resolve=>{signal=resolve;});const waiting=new Promise<void>(resolve=>{this.release=resolve;}),sql=this.ctx.storage.sql,original=Store.prototype.snapshot;let preparingReads=0;
  Store.prototype.snapshot=async function(owner){const result=await original.call(this,owner);
   if(sql.exec("SELECT id FROM push_jobs WHERE status='preparing' LIMIT 1").toArray().length&&++preparingReads===3){Store.prototype.snapshot=original;signal();await waiting;}
   return result;
  };
 }
 pauseReschedule(){
  let signal:()=>void=()=>{};this.started=new Promise<void>(resolve=>{signal=resolve;});const waiting=new Promise<void>(resolve=>{this.release=resolve;}),db=this.env.DB,original=db.prepare.bind(db);
  db.prepare=query=>new Proxy(original(query),{get(target,key){
   if(query==='SELECT revision FROM reminder_outbox WHERE applied_at IS NULL LIMIT 1'&&key==='first')return async(...args:unknown[])=>{db.prepare=original;const result=await Reflect.apply(target.first,target,args);signal();await waiting;return result;};
   const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
 }
}
