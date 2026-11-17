import {generateRegistrationOptions,verifyRegistrationResponse,generateAuthenticationOptions,verifyAuthenticationResponse,type RegistrationResponseJSON,type AuthenticationResponseJSON} from '@simplewebauthn/server';
import {makeDefaultProfile} from '../src/domain/profile';
export class HttpError extends Error{constructor(public status:number,public code:string){super(code);}}
export const digest=async(text:string)=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))).toString('hex');
const random=()=>Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
const sessionName='__Host-tracker_session',challengeName='__Host-tracker_challenge';
const cookie=(name:string,value:string,seconds:number)=>`${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`;
const extract=(cookies:string,name:string)=>cookies.split(';').map(c=>c.trim()).find(c=>c.startsWith(name+'='))?.slice(name.length+1)||'';
async function sessionHash(cookies:string){const token=extract(cookies,sessionName);return /^[\w-]{43}$/.test(token)?digest(token):'';}
export async function requireOwner(request:Request,db:D1Database):Promise<{ownerId:string;expires:number}>{
  return requireCookieOwner(request.headers.get('cookie')||'',db);
}
export async function requireCookieOwner(cookies:string,db:D1Database):Promise<{ownerId:string;expires:number}>{
  const hash=await sessionHash(cookies);
  const row=hash?await db.prepare('SELECT owner_id AS ownerId,expires FROM sessions WHERE token_hash=? AND expires>?').bind(hash,Date.now()).first<{ownerId:string;expires:number}>():null;
  if(!row)throw new HttpError(401,'authentication_required');return row;
}
type Owner={id:string;user_id:string;recovery_hash:string};
type Challenge={id:string;challenge:string;purpose:string;grant_kind:string;grant_hash:string;owner_id:string;user_id:string};
export type Reply={status:number;body:string;cookies?:string[]};
const ok=(body:unknown,cookies?:string[]):Reply=>({status:200,body:JSON.stringify(body),cookies});

export class AuthService{
  constructor(private env:Env){}
  get db(){return this.env.DB;}
  async challenge(purpose:string,kind:string,grantHash:string,ownerId:string,userId:string,value:string){
    await this.db.prepare('DELETE FROM challenges WHERE expires<=?').bind(Date.now()).run();
    if((await this.db.prepare('SELECT count(*) AS n FROM challenges').first<{n:number}>())!.n>=100)throw new HttpError(429,'try_later');
    const id=random();await this.db.prepare('INSERT INTO challenges VALUES(?,?,?,?,?,?,?,?)').bind(id,value,purpose,kind,grantHash,ownerId,userId,Date.now()+300000).run();
    return cookie(challengeName,id,300);
  }
  async consume(cookies:string,purpose:string){
    const id=extract(cookies,challengeName);
    const row=await this.db.prepare('DELETE FROM challenges WHERE id=? AND expires>? RETURNING *').bind(id,Date.now()).first<Challenge>();
    if(!row||row.purpose!==purpose)throw new HttpError(403,'challenge_invalid');return row;
  }
  async handle(path:string,method:string,body:Record<string,unknown>,cookies:string):Promise<Reply|null>{
    if(path==='/auth/state'&&method==='GET')return ok({initialized:Boolean(await this.db.prepare('SELECT id FROM owners LIMIT 1').first())});
    if(path==='/auth/session'&&method==='GET')return ok(await requireCookieOwner(cookies,this.db));
    if(path==='/auth/logout'&&method==='POST'){
      await this.db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sessionHash(cookies)).run();
      return ok({ok:true},[cookie(sessionName,'',0),cookie(challengeName,'',0)]);
    }
    if(path==='/auth/register/options'&&method==='POST')return this.registrationOptions(body,cookies);
    if(path==='/auth/register/verify'&&method==='POST')return this.registrationVerify(body,cookies);
    if(path==='/auth/login/options'&&method==='POST'){
      const owner=await this.db.prepare('SELECT * FROM owners LIMIT 1').first<Owner>();if(!owner)throw new HttpError(403,'access_denied');
      const credentials=await this.db.prepare('SELECT id FROM credentials WHERE owner_id=?').bind(owner.id).all<{id:string}>();
      const options=await generateAuthenticationOptions({rpID:this.env.RP_ID,userVerification:'required',allowCredentials:credentials.results.map(c=>({id:c.id}))});
      return ok({options},[await this.challenge('login','credential','',owner.id,owner.user_id,options.challenge)]);
    }
    if(path==='/auth/login/verify'&&method==='POST')return this.loginVerify(body,cookies);
    return null;
  }
  async registrationOptions(body:Record<string,unknown>,cookies:string){
    const owner=await this.db.prepare('SELECT * FROM owners LIMIT 1').first<Owner>();
    if(owner&&typeof body.invitationCode==='string')throw new HttpError(403,'access_denied');
    let kind='bootstrap',grantHash='',ownerId=owner?.id||crypto.randomUUID(),userId=owner?.user_id||random();
    if(!owner){
      grantHash=typeof body.invitationCode==='string'?await digest(body.invitationCode):'';
      if(!await this.db.prepare('SELECT 1 FROM provisioning WHERE id=1 AND token_hash=? AND used_by IS NULL').bind(grantHash).first())throw new HttpError(403,'access_denied');
    }else if(typeof body.recoveryCode==='string'){
      kind='recovery';grantHash=await digest(body.recoveryCode);
      if(!await this.db.prepare('SELECT 1 FROM owners WHERE id=? AND recovery_hash=?').bind(owner.id,grantHash).first())throw new HttpError(403,'access_denied');
    }else{
      await requireCookieOwner(cookies,this.db);kind='add';grantHash=await sessionHash(cookies);
    }
    const existing=owner&&kind==='add'?(await this.db.prepare('SELECT id FROM credentials WHERE owner_id=?').bind(owner.id).all<{id:string}>()).results:[];
    const options=await generateRegistrationOptions({rpName:'Мой ритм',rpID:this.env.RP_ID,userName:'Владелец трекера',userDisplayName:'Личное пространство',userID:new Uint8Array(Buffer.from(userId,'base64url')),attestationType:'none',supportedAlgorithmIDs:[-7,-257],authenticatorSelection:{residentKey:'required',userVerification:'required'},excludeCredentials:existing.map(c=>({id:c.id}))});
    return ok({options},[await this.challenge('register',kind,grantHash,ownerId,userId,options.challenge)]);
  }
  async registrationVerify(body:Record<string,unknown>,cookies:string){
    const challenge=await this.consume(cookies,'register');
    let info;
    try{const v=await verifyRegistrationResponse({response:body.response as RegistrationResponseJSON,expectedChallenge:challenge.challenge,expectedOrigin:this.env.APP_ORIGIN,expectedRPID:this.env.RP_ID,requireUserVerification:true,supportedAlgorithmIDs:[-7,-257]});if(!v.verified)throw Error();info=v.registrationInfo;}catch{throw new HttpError(403,'credential_invalid');}
    const recovery=challenge.grant_kind==='add'?null:random(),recoveryHash=recovery?await digest(recovery):'';
    const token=random(),hash=await digest(token),expires=Date.now()+30*86400000,guard=challenge.id,db=this.db;
    const statements:D1PreparedStatement[]=[];
    if(challenge.grant_kind==='bootstrap'){
      statements.push(db.prepare('UPDATE provisioning SET used_by=? WHERE id=1 AND token_hash=? AND used_by IS NULL').bind(guard,challenge.grant_hash));
      statements.push(db.prepare('INSERT INTO owners(id,user_id,recovery_hash,auth_guard) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM provisioning WHERE used_by=?) AND NOT EXISTS(SELECT 1 FROM owners)').bind(challenge.owner_id,challenge.user_id,recoveryHash,guard,guard));
    }else if(challenge.grant_kind==='recovery'){
      statements.push(db.prepare('UPDATE owners SET recovery_hash=?,auth_guard=? WHERE id=? AND recovery_hash=?').bind(recoveryHash,guard,challenge.owner_id,challenge.grant_hash));
      for(const table of ['sessions','credentials'])statements.push(db.prepare(`DELETE FROM ${table} WHERE owner_id=? AND EXISTS(SELECT 1 FROM owners WHERE id=? AND auth_guard=?)`).bind(challenge.owner_id,challenge.owner_id,guard));
    }else{
      if(await sessionHash(cookies)!==challenge.grant_hash)throw new HttpError(403,'access_denied');
      statements.push(db.prepare('UPDATE owners SET auth_guard=? WHERE id=? AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND owner_id=? AND expires>?)').bind(guard,challenge.owner_id,challenge.grant_hash,challenge.owner_id,Date.now()));
    }
    const credential=info.credential,index=statements.length;
    statements.push(db.prepare('INSERT INTO credentials(id,owner_id,public_key,counter,transports) SELECT ?,id,?,?,? FROM owners WHERE id=? AND auth_guard=?').bind(credential.id,Buffer.from(credential.publicKey).toString('base64url'),credential.counter,JSON.stringify(credential.transports||[]),challenge.owner_id,guard));
    statements.push(db.prepare('INSERT INTO sessions SELECT ?,id,? FROM owners WHERE id=? AND auth_guard=?').bind(hash,expires,challenge.owner_id,guard));
    if(challenge.grant_kind==='bootstrap')statements.push(db.prepare("INSERT INTO entities SELECT id,'profile','profile',0,0,? FROM owners WHERE id=? AND auth_guard=?").bind(JSON.stringify(makeDefaultProfile()),challenge.owner_id,guard));
    const committed=await db.batch(statements);if(committed[index].meta.changes!==1)throw new HttpError(403,'access_denied');
    return ok({ownerId:challenge.owner_id,expires,...(recovery?{recoveryCode:recovery}:{})},[cookie(sessionName,token,30*86400),cookie(challengeName,'',0)]);
  }
  async loginVerify(body:Record<string,unknown>,cookies:string){
    const c=await this.consume(cookies,'login'),response=body.response as AuthenticationResponseJSON;
    if(!response||typeof response.id!=='string')throw new HttpError(403,'credential_invalid');
    const stored=await this.db.prepare('SELECT * FROM credentials WHERE id=? AND owner_id=?').bind(response.id,c.owner_id).first<{id:string;public_key:string;counter:number;transports:string}>();
    if(!stored)throw new HttpError(403,'credential_invalid');
    let counter:number;
    try{const v=await verifyAuthenticationResponse({response,expectedChallenge:c.challenge,expectedOrigin:this.env.APP_ORIGIN,expectedRPID:this.env.RP_ID,requireUserVerification:true,credential:{id:stored.id,publicKey:new Uint8Array(Buffer.from(stored.public_key,'base64url')),counter:stored.counter}});if(!v.verified)throw Error();counter=v.authenticationInfo.newCounter;}catch{throw new HttpError(403,'credential_invalid');}
    const token=random(),hash=await digest(token),expires=Date.now()+30*86400000;
    const results=await this.db.batch([
      this.db.prepare('UPDATE credentials SET counter=?,auth_guard=? WHERE id=? AND owner_id=? AND counter=?').bind(counter,c.id,stored.id,c.owner_id,stored.counter),
      this.db.prepare('INSERT INTO sessions SELECT ?,owner_id,? FROM credentials WHERE id=? AND auth_guard=?').bind(hash,expires,stored.id,c.id),
    ]);
    if(results[1].meta.changes!==1)throw new HttpError(403,'credential_invalid');
    return ok({ownerId:c.owner_id,expires},[cookie(sessionName,token,30*86400),cookie(challengeName,'',0)]);
  }
}
