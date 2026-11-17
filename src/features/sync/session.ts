import type {Session} from '../auth/client';
export const sessionCacheKey='moy-ritm:last-owner';
const key=sessionCacheKey;
// Only an owner ID and expiry; authentication remains in the HttpOnly cookie.
export function rememberSession(session:Session){localStorage.setItem(key,JSON.stringify({ownerId:session.ownerId,expires:session.expires}));}
export function forgetSession(){localStorage.removeItem(key);}
export function cachedSession():Session|null{
  try{const s:unknown=JSON.parse(localStorage.getItem(key)||'null');if(s&&typeof s==='object'&&'ownerId' in s&&typeof s.ownerId==='string'&&/^[\w-]{1,128}$/.test(s.ownerId)&&'expires' in s&&typeof s.expires==='number'&&s.expires>Date.now())return {ownerId:s.ownerId,expires:s.expires};}catch{}return null;
}
