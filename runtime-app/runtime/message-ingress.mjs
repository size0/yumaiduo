// Admission metadata is signed by the local plugin, separate from the immutable
// buyer message used by RuntimeStore deduplication. Never store it as buyer text.
export function messageIngressExpired(body,now=Date.now()){
 const i=body.ingress;if(i===undefined)return false;
 const keys=['schema_version','source_event_id','source_message_id','source_ts','received_at','deadline_at','cutover_at'];
 if(!i||typeof i!=='object'||Array.isArray(i)||Object.keys(i).some(k=>!keys.includes(k))||i.schema_version!==1
  ||body.identity?.platform!=='xianyu'||typeof i.source_event_id!=='string'||!i.source_event_id||i.source_event_id.length>200||i.source_message_id!==body.message?.id
  ||!['source_ts','received_at','deadline_at','cutover_at'].every(k=>Number.isSafeInteger(i[k])&&i[k]>0)
  ||i.deadline_at!==Math.min(i.source_ts,i.received_at)+120000)throw Object.assign(Error('IM_INGRESS_INVALID'),{code:'IM_INGRESS_INVALID'});
 return i.source_ts<i.cutover_at||i.received_at<i.cutover_at||i.source_ts>now+5000||i.received_at>now+2000||now>i.deadline_at;
}
