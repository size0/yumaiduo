// Reuse only the real, scope-checked history already read by quote authorization.
// Expired/incomplete observations fall back to the existing sender check.
export function quotePauseHistory(snapshot,identity,seconds,now=Date.now()){
 if(!snapshot||!Number.isInteger(seconds)||seconds<=0||!Number.isFinite(snapshot.observed_at)||snapshot.observed_at>now||now-snapshot.observed_at>=2000||!Array.isArray(snapshot.rows)||snapshot.rows.length>100)return null;
 const rows=snapshot.rows;
 if(rows.some(m=>!m||m.accountUnb!==identity.shop_id||m.peerUnb!==identity.buyer_id||m.chatId!==identity.chat_id||typeof m.messageId!=='string'||!m.messageId||m.messageId.length>200||!['inbound','outbound'].includes(m.direction)||!Number.isSafeInteger(m.sentAtMs)||m.sentAtMs<0||m.sentAtMs>now+5000))return null;
 const complete=rows.length<100||rows.some(m=>m.sentAtMs<=now-seconds*1000);
 if(!complete)return null;
 return {complete:true,observations:rows.map(m=>Object.fromEntries(['messageId','accountUnb','chatId','peerUnb','direction','sentAtMs'].map(k=>[k,m[k]])))};
}
