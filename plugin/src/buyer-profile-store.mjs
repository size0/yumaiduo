// Display metadata only: never an order owner, payment or transaction proof.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,existsSync,chmodSync} from 'node:fs';import {dirname} from 'node:path';
const valid=key=>key&&typeof key.tenant_id==='string'&&key.tenant_id.length>0&&key.tenant_id.length<=100&&['shop_id','buyer_id'].every(k=>typeof key[k]==='string'&&/^\d{1,64}$/.test(key[k]));
export const profileName=value=>typeof value==='string'&&value.trim()&&!/[*＊]{2,}/u.test(value)?value.trim().slice(0,200):'';
const avatar=value=>{try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:'';}catch{return '';}};
export class BuyerProfileStore{
 constructor(file){if(file!==':memory:')mkdirSync(dirname(file),{recursive:true,mode:0o700});const existed=file!==':memory:'&&existsSync(file);this.db=new DatabaseSync(file);if(file!==':memory:'&&!existed)chmodSync(file,0o600);this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS buyer_profiles(tenant_id TEXT NOT NULL,shop_id TEXT NOT NULL,buyer_id TEXT NOT NULL,buyer_name TEXT NOT NULL DEFAULT '',avatar_url TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'missing',observed_at INTEGER NOT NULL DEFAULT 0,last_attempt_at INTEGER NOT NULL DEFAULT 0,next_refresh_at INTEGER NOT NULL DEFAULT 0,requested INTEGER NOT NULL DEFAULT 0,last_requested_at INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0,last_error TEXT,PRIMARY KEY(tenant_id,shop_id,buyer_id));
 CREATE INDEX IF NOT EXISTS buyer_profiles_due ON buyer_profiles(requested,next_refresh_at,last_attempt_at);`);}
 get(key){if(!valid(key))throw Error('BUYER_SCOPE_REQUIRED');return this.db.prepare('SELECT * FROM buyer_profiles WHERE tenant_id=? AND shop_id=? AND buyer_id=?').get(key.tenant_id,key.shop_id,key.buyer_id)||null;}
 request(key,now=Date.now()){
  if(!valid(key))throw Error('BUYER_SCOPE_REQUIRED');
  this.db.prepare(`INSERT INTO buyer_profiles(tenant_id,shop_id,buyer_id,requested,last_requested_at) VALUES(?,?,?,1,?) ON CONFLICT(tenant_id,shop_id,buyer_id) DO UPDATE SET requested=CASE WHEN buyer_profiles.next_refresh_at<=excluded.last_requested_at THEN 1 ELSE buyer_profiles.requested END,last_requested_at=excluded.last_requested_at`).run(key.tenant_id,key.shop_id,key.buyer_id,now);
 }
 observe(value,now=Date.now()){
  if(!valid(value)||!Number.isSafeInteger(now)||now<=0)throw Error('BUYER_SCOPE_REQUIRED');const name=profileName(value.buyer_name);this.request(value,now);if(!name)return;
  this.db.prepare(`UPDATE buyer_profiles SET buyer_name=?,avatar_url=CASE WHEN ?!='' THEN ? ELSE avatar_url END,status='available',observed_at=?,last_attempt_at=?,next_refresh_at=?,requested=0,failures=0,last_error=NULL WHERE tenant_id=? AND shop_id=? AND buyer_id=? AND observed_at<=?`).run(name,avatar(value.avatar_url),avatar(value.avatar_url),now,now,now+6*3600000,value.tenant_id,value.shop_id,value.buyer_id,now);
 }
 defer(key,now=Date.now(),code='PROFILE_READ_UNAVAILABLE'){
  this.request(key,now);const p=this.get(key);const budget=code==='BUYER_PROFILE_READ_DEFERRED',failures=budget?p.failures:p.failures+1,delay=budget?5000:Math.min(1800000,60000*2**Math.min(failures-1,5));
  this.db.prepare("UPDATE buyer_profiles SET status=CASE WHEN buyer_name!='' THEN 'stale' ELSE 'missing' END,last_attempt_at=?,next_refresh_at=?,requested=1,failures=?,last_error=? WHERE tenant_id=? AND shop_id=? AND buyer_id=?").run(now,now+delay,failures,/^[A-Z_]{1,80}$/.test(code)?code:'PROFILE_READ_UNAVAILABLE',key.tenant_id,key.shop_id,key.buyer_id);
 }
 next(now=Date.now()){return this.db.prepare('SELECT * FROM buyer_profiles WHERE requested=1 AND next_refresh_at<=? ORDER BY last_attempt_at,last_requested_at DESC,tenant_id,shop_id,buyer_id LIMIT 1').get(now)||null;}
 close(){this.db.close();}
}
export function readCachedBuyerProfiles(body,store,tenant,now=Date.now()){
 if(body?.tenant_id!==tenant||!Array.isArray(body.buyers)||body.buyers.length>1000||body.buyers.some(k=>!valid({...k,tenant_id:tenant})))throw Error('BUYER_SCOPE_REQUIRED');
 const profiles=[],seen=new Set();store.db.exec('BEGIN IMMEDIATE');try{for(const key of body.buyers){const identity={tenant_id:tenant,shop_id:key.shop_id,buyer_id:key.buyer_id},id=JSON.stringify(identity);if(seen.has(id))continue;seen.add(id);store.request(identity,now);const p=store.get(identity);profiles.push({...identity,buyer_name:p.buyer_name,avatar_url:p.avatar_url,status:p.buyer_name&&p.next_refresh_at<=now?'stale':p.status,observed_at:p.observed_at?new Date(p.observed_at).toISOString():null});}
 store.db.exec('COMMIT');}catch(e){store.db.exec('ROLLBACK');throw e;}
 return {ok:true,source:'local_profile_store',profiles};
}
export function createProfileRefresher(store,{enabled,read,now=Date.now}){
 let busy=false,paused=false;return {get busy(){return busy;},get paused(){return paused;},pause(){paused=true;},resume(){paused=false;},async tick(){if(paused||busy||!enabled())return false;const key=store.next(now());if(!key)return false;busy=true;try{const p=await read({tenant_id:key.tenant_id,shop_id:key.shop_id,buyer_id:key.buyer_id});if(p?.shop_id!==key.shop_id||p?.buyer_id!==key.buyer_id)throw Error('BUYER_IDENTITY_MISMATCH');if(profileName(p.buyer_name)&&p.upstream_empty!==true)store.observe({...p,tenant_id:key.tenant_id},Number.isSafeInteger(p.profile_observed_at)?Math.min(p.profile_observed_at,now()):now());else store.defer(key,now(),'EMPTY_NAME');return true;}catch(e){store.defer(key,now(),e?.code||e?.message);return false;}finally{busy=false;}}};
}
export function observeProfileWebhook(event,store,tenant,now=Date.now()){
 const p=event?.payload,key={tenant_id:tenant,shop_id:String(p?.accountUnb||''),buyer_id:String(p?.peerUnb||'')};
 if(event?.event!=='im.message.received'||String(event.tenantId||event.tenant_id)!==tenant||!valid(key))return;
 const name=profileName(p.peerNick||p.peerNickname);if(name)store.observe({...key,buyer_name:name,avatar_url:p.peerAvatar||p.peerAvatarUrl},now);
}
