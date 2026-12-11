import {createHash} from 'node:crypto';
import {checkIdentity} from './store.mjs';
export function observeChannelOrderNotice(store,identity,notice){
 const scope=checkIdentity(identity),now=Date.now(),at=Date.parse(notice?.observed_at),occurred=Date.parse(notice?.occurred_at);
 if(!notice||identity.platform!=='taobao'||notice.source!=='mtop.taobao.qianniu.cs.trade.query'||!['FOUND','MISSING','ERROR','AMBIGUOUS'].includes(notice.read_state)||!/^\d{1,30}$/.test(notice.order_id||'')||typeof notice.notice_id!=='string'||!notice.notice_id||notice.notice_id.length>200||!Number.isFinite(at)||now-at>90000||at>now+30000||!Number.isFinite(occurred)||occurred>at+30000)throw Error('CHANNEL_ORDER_NOTICE_INVALID');
 // This notice is conversation context only: no payment facts or fulfillment
 // permissions are created, even if a sender supplies payment fields.
 store.db.exec('CREATE TABLE IF NOT EXISTS channel_order_notices(id TEXT PRIMARY KEY,scope TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);');
 const id=createHash('sha256').update(JSON.stringify([scope,notice.notice_id])).digest('hex');
 const body={kind:'native_order_review',identity,order_id:notice.order_id,notice_id:notice.notice_id,source:notice.source,read_state:notice.read_state,occurred_at:notice.occurred_at,observed_at:notice.observed_at,payment_verified:false,transactions_authorized:false};
 const old=store.db.prepare('SELECT body FROM channel_order_notices WHERE id=?').get(id);
 if(old){const prior=JSON.parse(old.body);if(prior.order_id!==body.order_id||prior.occurred_at!==body.occurred_at)throw Error('CHANNEL_ORDER_NOTICE_CONFLICT');}
 const session=store.session(scope);
 if(!session?.state){store.db.prepare('INSERT OR IGNORE INTO channel_order_notices VALUES(?,?,?,?)').run(id,scope,JSON.stringify(body),now);return {observed:true,reason:'CONVERSATION_NOT_STARTED',transactions_authorized:false};}
 const state=session.state;
 if(Date.parse(state.order_notice?.occurred_at)>occurred)return {observed:false,reason:'OLDER_NOTICE',transactions_authorized:false};
 if(state.order_notice&&Date.parse(state.order_notice.occurred_at)===occurred&&state.order_notice.order_id!==body.order_id)throw Error('CHANNEL_ORDER_NOTICE_CONFLICT');
 if(state.inquiry_context?.task_id===state.task_id&&state.inquiry_context.explicit_new&&occurred>=(state.inquiry_context.source_received_at??Infinity)&&state.inquiry_context.previous_order_id!==body.order_id)state.inquiry_context.order_review_required=true;
 state.order_notice=body;
 store.db.exec('BEGIN IMMEDIATE');try{
  store.db.prepare('INSERT OR IGNORE INTO channel_order_notices VALUES(?,?,?,?)').run(id,scope,JSON.stringify(body),now);store.save(scope,state);
  store.trace(scope,null,{type:'native_order_context_observed',order_id:body.order_id,notice_id:body.notice_id,read_state:body.read_state,transactions_authorized:false});store.db.exec('COMMIT');
 }catch(error){store.db.exec('ROLLBACK');throw error;}
 return {observed:true,transactions_authorized:false};
}
export function attachLastChannelNotice(store,identity){
 if(identity.platform!=='taobao'||!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='channel_order_notices'").get())return;
 const scope=checkIdentity(identity),state=store.session(scope)?.state;if(!state||state.order_notice)return;
 const rows=store.db.prepare('SELECT body FROM channel_order_notices WHERE scope=? AND created>=? ORDER BY created DESC LIMIT 100').all(scope,Date.now()-86400000).map(r=>JSON.parse(r.body)).sort((a,b)=>Date.parse(b.occurred_at)-Date.parse(a.occurred_at));
 if(rows[0]){state.order_notice=rows[0];store.save(scope,state);}
}
