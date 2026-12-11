import {scopeKey} from './store.mjs';
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
export function reconcileOwnTerms(store,scope,identity,state){
 const result={changed:false,cleared:[],retagged:0};
 if(!state||scopeKey(identity)!==scope)return result;
 const binding=JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id,identity.buyer_id,identity.chat_id]);
 const history=state.conversation_observation;
 const trusted=history?.status==='verified'&&history.task_id===state.task_id&&(identity.platform==='xianyu'?!history.source:history.source===(identity.platform==='pinduoduo'?'pdd_official_partial':'taobao_official_partial'));
 const rows=trusted&&Array.isArray(history.messages)?history.messages:[];
 const fields=['manual_terms_boundary','manual_reply_cutoff'];
 const ids=[...new Set([...fields.map(k=>state[k]?.message_id),...rows.slice(-200).filter(m=>m.direction==='outbound'&&m.sender==='human_or_other').map(m=>m.message_id)].filter(id=>typeof id==='string'&&id&&!id.startsWith('local-')))];
 if(!ids.length)return result;
 const own=new Set();
 for(const row of store.db.prepare("SELECT body,receipt FROM commands WHERE scope=? AND type='text' AND status='succeeded' AND json_extract(receipt,'$.message_id') IN ("+ids.map(()=>'?').join(',')+")").all(scope,...ids)){
  const body=parse(row.body),receipt=parse(row.receipt);
  if(/^operator-manual-/u.test(receipt?.evidence_ref||'')||body?.task_id!==state.task_id||receipt?.status!=='succeeded'||!['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>body.identity?.[k]===identity[k]))continue;
  own.add(receipt.message_id);
 }
 for(const key of fields){const proof=state[key];if(proof?.task_id===state.task_id&&proof.scope===binding&&proof.transactions_authorized===false&&own.has(proof.message_id)){delete state[key];result.cleared.push(key);}}
 for(const message of rows)if(message.direction==='outbound'&&message.sender==='human_or_other'&&own.has(message.message_id)){message.sender='agent';result.retagged++;}
 result.changed=!!(result.cleared.length||result.retagged);return result;
}
