import {startRegistration,startAuthentication} from '@simplewebauthn/browser';
import type {PublicKeyCredentialCreationOptionsJSON,PublicKeyCredentialRequestOptionsJSON} from '@simplewebauthn/browser';
export type Session={ownerId:string;expires:number};
export class ApiError extends Error{constructor(public status:number,public code:string){super(code);}}
export async function request<T>(path:string,body?:unknown):Promise<T>{
  const r=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await r.json();if(!r.ok){const code=data&&typeof data==='object'&&'error' in data&&typeof data.error==='string'?data.error:'temporarily_unavailable';throw new ApiError(r.status,code);}return data as T;
}
export async function register(grant:{invitationCode?:string;recoveryCode?:string}={}):Promise<Session&{recoveryCode?:string}>{
  const {options}=await request<{options:PublicKeyCredentialCreationOptionsJSON}>('/auth/register/options',grant);
  const response=await startRegistration({optionsJSON:options});return request('/auth/register/verify',{response});
}
export async function login():Promise<Session>{
  const {options}=await request<{options:PublicKeyCredentialRequestOptionsJSON}>('/auth/login/options',{});
  const response=await startAuthentication({optionsJSON:options});return request('/auth/login/verify',{response});
}
export const logout=()=>request('/auth/logout',{});
export function friendlyError(error:unknown):string{
  if(error instanceof ApiError){
    if(error.status===401)return 'Войди снова, чтобы продолжить.';
    if(error.status===403)return 'Вход не подтверждён. Проверь приглашение или код и повтори попытку.';
    if(error.status===429)return 'Слишком много попыток. Подожди немного.';
    if(error.code==='origin_mismatch')return 'Адрес приложения не совпадает с настройкой входа.';
    return 'Сервер временно недоступен. Изменения остаются на устройстве.';
  }
  if(error instanceof Error&&['NotAllowedError','AbortError'].includes(error.name))return 'Подтверждение passkey отменено. Можно попробовать ещё раз.';
  return 'Не удалось подключиться. Проверь интернет и повтори попытку.';
}
