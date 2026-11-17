import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import type {PublicKeyCredentialCreationOptionsJSON,PublicKeyCredentialRequestOptionsJSON} from '@simplewebauthn/server';
import {runtime,type TestRuntime,origin} from '../fixtures/runtime';
import {authenticator} from '../fixtures/authenticator';
let app:TestRuntime;
beforeEach(async()=>{app=await runtime();});afterEach(async()=>{if(app)await app.close();});
describe('вход единственного владельца',()=>{
  it('не отдаёт данные анониму и не разрешает открытое создание владельца',async()=>{
    const c=app.client();expect((await c.request('GET','/api/snapshot')).status).toBe(401);
    expect((await c.request('POST','/auth/register/options',{})).status).toBe(403);
    expect((await c.request('POST','/auth/register/options',{invitationCode:'wrong'})).status).toBe(403);
  });
  it('создаёт владельца по приглашению и хранит только хеш сессии',async()=>{
    const c=app.client(),created=await app.enroll(c);expect(created.recoveryCode?.length).toBeGreaterThanOrEqual(40);
    const session=await c.request<{ownerId:string;expires:number}>('GET','/auth/session');expect(session.status).toBe(200);expect(session.body.ownerId).toBe(created.ownerId);
    const row=await app.db.prepare('SELECT token_hash,expires FROM sessions').first<{token_hash:string;expires:number}>();
    expect(row?.token_hash).not.toBe(c.jar.get('__Host-tracker_session'));expect(row!.expires-Date.now()).toBeGreaterThan(29*86400000);
    const other=app.client();expect((await other.request('POST','/auth/register/options',{invitationCode:app.invitation})).status).toBe(403);
    expect((await other.request('GET','/api/profile')).status).toBe(401);
  });
  it('проверяет origin HTTP и origin в подписанном ответе WebAuthn',async()=>{
    const c=app.client();expect((await c.request('POST','/auth/register/options',{invitationCode:app.invitation},{origin:'https://wrong.test'})).status).toBe(403);
    const o=await c.request<{options:PublicKeyCredentialCreationOptionsJSON}>('POST','/auth/register/options',{invitationCode:app.invitation});
    expect((await c.request('POST','/auth/register/verify',{response:authenticator().register(o.body.options,'https://wrong.test')})).status).toBe(403);
  });
  it('принимает настоящую подпись passkey, отвергает подделку и повтор challenge',async()=>{
    const c=app.client(),created=await app.enroll(c),second=app.client();
    const options=await second.request<{options:PublicKeyCredentialRequestOptionsJSON}>('POST','/auth/login/options',{});
    const response=created.key.authenticate(options.body.options.challenge);const verified=await second.request('POST','/auth/login/verify',{response});
    expect(verified.status).toBe(200);const cookies=verified.headers.getSetCookie().join(';');expect(cookies).toContain('HttpOnly');expect(cookies).toContain('Secure');expect(cookies).toContain('SameSite=Strict');
    expect((await second.request('POST','/auth/login/verify',{response})).status).toBe(403);
    const o=await second.request<{options:PublicKeyCredentialRequestOptionsJSON}>('POST','/auth/login/options',{});const forged=created.key.authenticate(o.body.options.challenge);forged.response.signature='AAAA';
    expect((await second.request('POST','/auth/login/verify',{response:forged})).status).toBe(403);
  });
  it('logout отзывает сессию, включая сохранённую копию cookie',async()=>{
    const c=app.client();await app.enroll(c);const cookie=c.jar.get('__Host-tracker_session')!;expect((await c.request('POST','/auth/logout',{})).status).toBe(200);
    expect((await c.request('GET','/auth/session',undefined,{cookie:'__Host-tracker_session='+cookie})).status).toBe(401);
  });
  it('добавляет второй passkey только из доверенной сессии',async()=>{
    const c=app.client(),first=await app.enroll(c),added=await app.enroll(c,authenticator(),{});expect(added.ownerId).toBe(first.ownerId);
    const count=await app.db.prepare('SELECT count(*) AS n FROM credentials').first<{n:number}>();expect(count?.n).toBe(2);
  });
  it('восстановление одноразовым кодом отзывает старые ключи и сессии',async()=>{
    const c=app.client(),first=await app.enroll(c),recovered=app.client();const next=await app.enroll(recovered,authenticator(),{recoveryCode:first.recoveryCode!});
    expect(next.ownerId).toBe(first.ownerId);expect(next.recoveryCode).not.toBe(first.recoveryCode);
    expect((await c.request('GET','/auth/session')).status).toBe(401);
    expect((await app.client().request('POST','/auth/register/options',{recoveryCode:first.recoveryCode})).status).toBe(403);
    const count=await app.db.prepare('SELECT count(*) AS n FROM credentials').first<{n:number}>();expect(count?.n).toBe(1);
  });
});
