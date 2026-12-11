// Two different things: who owns the conversation, and whether a human price is
// still the price to quote. A platform system line is not human activity.
const SYSTEM=/^(?:我已修改价格|我已发货|你已发货|我已付款|我已拍下|点击发货|订单已发货|买家已)/u;
const humanish=m=>m&&m.direction==='outbound'&&m.sender==='human_or_other'&&typeof m.text==='string'&&m.text.trim()&&!SYSTEM.test(m.text.trim())&&Number.isFinite(Date.parse(m.sent_at));
export function credibleHumanActivityAt(messages=[]){
  return messages.filter(humanish).reduce((late,m)=>Math.max(late,Date.parse(m.sent_at)),0);
}
export function manualBoundaryState({sessionHuman=false,humanActivityAt=0,termsAt=0,termsMessageId=null,now=Date.now(),takeoverMs=20*60000,termsTtlMs=20*60000}={}){
  const activityFresh=humanActivityAt>0&&now-humanActivityAt<=takeoverMs;
  const termsFresh=termsAt>0&&now-termsAt<=termsTtlMs;
  if(sessionHuman)return {hold:true,blocksSend:true,termsActive:false,reason:'session_holds_reception'};
  if(activityFresh)return {hold:true,blocksSend:true,termsActive:termsFresh,reason:'human_active'};
  if(termsFresh)return {hold:true,blocksSend:false,termsActive:true,termsMessageId,reason:'manual_terms_only',termsExpiresAt:termsAt+termsTtlMs};
  return {hold:false,blocksSend:false,termsActive:false,reason:null};
}
// Which message may legitimately serve as the human price for this conversation.

export function quoteSourceTrusted(message){
  if(!message||message.direction!=='outbound')return false;
  if(message.source&&/system|auto|platform|notice/u.test(message.source))return false;
  const text=String(message.text||'').trim();
  if(!text||SYSTEM.test(text))return false;
  if(message.source==='operator')return true;
  return /[0-9]+(?:\.[0-9]{1,2})?\s*元/u.test(text)||/[0-9]{2,5}\s*(?:一张|每张)/u.test(text);
}
export function selectHumanQuote(messages=[],{messageId=null}={}){
  const ordered=[...messages].sort((a,b)=>Date.parse(a.sent_at)-Date.parse(b.sent_at));
  const candidates=ordered.filter(quoteSourceTrusted);
  if(messageId){
    const hit=candidates.find(m=>m.message_id===messageId||m.id===messageId);
    return hit||null;
  }
  return candidates.at(-1)||null;
}
export function buyerMentionedAmounts(messages=[]){
  const patterns=[/([0-9]+(?:\.[0-9]{1,2})?)\s*元/gu,/([0-9]{2,5})\s*(?:一张|每张)/gu];
  return messages.filter(m=>m.direction==='inbound').flatMap(m=>{
    const text=String(m.text||'');
    return patterns.flatMap(re=>[...text.matchAll(re)].map(x=>x[1]));
  });
}
