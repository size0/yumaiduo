// Display names only. Keep the cache in the long-lived SDK process, not in
// short-lived Python ledger readers. Never reuse this as order/payment proof.
import {profileName} from './buyer-profile-store.mjs';
const profiles=new WeakMap();
const profileBudget=new WeakMap();
const refreshWindowMs=60_000;
const maxRefreshesPerWindow=8;
const profileLifetimeMs=6*60*60_000;

function reserveProfileRefresh(client, at){
  let budget=profileBudget.get(client);
  if(!budget||at<budget.startedAt||at-budget.startedAt>=refreshWindowMs){
    budget={startedAt:at,used:0};
    profileBudget.set(client,budget);
  }
  if(budget.used>=maxRefreshesPerWindow){
    const error=Error('BUYER_PROFILE_READ_DEFERRED');
    error.code='BUYER_PROFILE_READ_DEFERRED';
    throw error;
  }
  budget.used++;
}
export async function readBuyerProfile(body, client, tenantId, now=Date.now, durable=null) {
  if (typeof tenantId!=='string'||!tenantId||body?.tenant_id!==tenantId||
      !['shop_id','buyer_id'].every(k=>typeof body[k]==='string'&&/^\d{1,64}$/.test(body[k]))||
      !client||typeof client.im?.getSessionByPeer!=='function')
    throw new Error('BUYER_SCOPE_REQUIRED');
  let cache=profiles.get(client);if(!cache){cache=new Map();profiles.set(client,cache);}
  const key=JSON.stringify([tenantId,body.shop_id,body.buyer_id]),cached=cache.get(key);
  if(cached&&(cached.pending?now()<cached.pendingUntil:now()<cached.until))return {...await cached.promise};
  const saved=durable?.get({...body,tenant_id:tenantId});
  if(saved?.buyer_name&&saved.status==='available'&&saved.next_refresh_at>now())return {shop_id:body.shop_id,buyer_id:body.buyer_id,buyer_name:saved.buyer_name,avatar_url:saved.avatar_url,profile_observed_at:saved.observed_at};
  reserveProfileRefresh(client,now());
  const failures=cached?.failures||0;
  const entry={pending:true,pendingUntil:now()+10000,until:0,failures};
  entry.promise=(async()=>{
    const session=await client.im.getSessionByPeer(body.shop_id,body.buyer_id);
    if(!session||String(session.accountUnb)!==body.shop_id||String(session.peerUnb)!==body.buyer_id)
      throw Error('BUYER_IDENTITY_MISMATCH');
    const returned=profileName(session.peerNick),observed=now();
    const previous=durable?.get({...body,tenant_id:tenantId});
    const profile={shop_id:body.shop_id,buyer_id:body.buyer_id,buyer_name:returned||previous?.buyer_name||'',avatar_url:typeof session.peerAvatar==='string'?session.peerAvatar:previous?.avatar_url||'',upstream_empty:!returned,profile_observed_at:returned?observed:previous?.observed_at||null};
    if(durable){if(returned)durable.observe({...profile,tenant_id:tenantId},now());else durable.defer({...body,tenant_id:tenantId},now(),'EMPTY_NAME');}
    entry.pending=false;entry.failures=0;entry.until=now()+(returned?profileLifetimeMs:60000);return profile;
  })().catch(error=>{entry.pending=false;entry.failures=failures+1;entry.until=now()+Math.min(1800000,60000*2**Math.min(entry.failures-1,5));throw error;});
  cache.set(key,entry);while(cache.size>1024)cache.delete(cache.keys().next().value);
  return {...await entry.promise};
}
