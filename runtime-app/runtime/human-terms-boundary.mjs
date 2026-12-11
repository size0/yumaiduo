import {ownRepriceStateNotice} from './own-reprice-notice.mjs';
import {MANUAL_TERMS_TTL_MS,operatorEvidence,operatorMessageSource,manualQuoteEcho,manualTermsTextAnalysis} from './manual-terms-purpose.mjs';
// Positive official human terms evidence only. It blocks automation; it never
// imports a price/seat into a purchase contract or authorizes a transaction.
const sources={pinduoduo:'pdd_official_partial',taobao:'taobao_official_partial'};
const binding=identity=>JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id,identity.buyer_id,identity.chat_id]);
const terms=text=>/^(?:\d{1,2}张(?:共|一共)?)?\d{1,4}(?:\.\d{1,2})?\s*(?:元|块)?(?:一张|每张|\/张)?[。！!\s]*$/u.test(text)
 ||/\d+排\s*\d+|(?:拍下|你拍|您拍).{0,8}改价|我已修改价格|(?:已经|已|这边).{0,4}锁座|(?:共|总价|一共)\s*\d+(?:\.\d+)?\s*元/u.test(text);
// A short human answer can confirm terms already supplied by the buyer.
// It invalidates automatic pricing; it never invents an amount or seat contract.
function confirmsBuyerTerms(row,rows,anchor){
 const at=Date.parse(row.sent_at),text=String(row.text||'').normalize('NFKC').trim();
 if(!/^(?:是(?:的)?|对(?:的)?|没错|就是(?:这|这个)(?:价格|价|座位|位置)?|可以(?:的)?|嗯[，,\s]*对)[。！!\s]*$/u.test(text))return false;
 const buyer=rows.slice(0,rows.indexOf(row)).findLast(m=>m.direction==='inbound'&&m.sender==='buyer');
 if(!buyer||buyer.type!=='text'||Date.parse(buyer.sent_at)<=anchor||!Number.isFinite(Date.parse(buyer.sent_at))||Date.parse(buyer.sent_at)>at||at-Date.parse(buyer.sent_at)>120000)return false;
 return /(?:这个|这|是|就是|按).{0,10}(?:价格|价钱|金额)|(?:价格|价钱|金额).{0,6}(?:吗|嘛|对|是)|(?:就是|是|按|我选|我要).{0,8}(?:这个座位|这两个座位|这个位置|这两个位置)/u.test(String(buyer.text||'').normalize('NFKC'));
}
// Only a message that is provably an operator-authored outbound chat bubble may
// establish the manual-terms boundary. Platform notices ("我已修改价格，等待你
// 付款") are history facts, not a human price, so they can never create it.
function operatorTermsRow(state,identity,row,now){
 return operatorEvidence(row)&&['text','other'].includes(row.type)&&typeof row.message_id==='string'&&!row.message_id.startsWith('local-')
  &&!ownRepriceStateNotice(state,identity,row,now);
}
export function humanTermsBoundary(state,identity,now=Date.now()){
 if(!state||typeof state.task_id!=='string'||!state.task_id||!['pinduoduo','taobao','xianyu'].includes(identity?.platform))return null;
 const cutoff=state.inquiry_context?.task_id===state.task_id&&state.inquiry_context?.explicit_new===true?state.inquiry_context.source_received_at:0;
 const saved=state.manual_terms_boundary;
 const savedRow=(state.conversation_observation?.messages||[]).find(m=>m.message_id===saved?.message_id);
 // A previously saved boundary is only reused while it is still expiring on the
 // manual-terms clock and the source message is still operator-authored. This
 // also retires boundaries created from platform system lines.
 if(savedRow&&operatorEvidence(savedRow)&&!ownRepriceStateNotice(state,identity,savedRow,now)&&saved?.task_id===state.task_id&&saved.transactions_authorized===false&&saved.scope===binding(identity)&&Number.isFinite(saved.at)&&saved.at>(cutoff||0)&&saved.at<=now+2000&&now-saved.at<=MANUAL_TERMS_TTL_MS)return {...saved,source:operatorMessageSource(savedRow)};
 const h=state.conversation_observation;
 if(h?.status!=='verified'||h.task_id!==state.task_id||(identity.platform==='xianyu'?!!h.source:h.source!==sources[identity.platform]))return null;
 const captured=Date.parse(h.captured_at);if(!Number.isFinite(captured)||captured>now+2000||now-captured>900000)return null;
 const rows=h.messages||[],image=state.task_image?.task_id===state.task_id&&rows.find(m=>m.message_id===state.task_image.message_id&&m.direction==='inbound'&&m.sender==='buyer'&&m.type==='image');
 const anchor=Math.max(Date.parse(image?.sent_at)||0,Number.isSafeInteger(cutoff)?cutoff:0);
 if(!anchor)return null;
 const row=rows.findLast(m=>operatorTermsRow(state,identity,m,now)&&(terms(String(m.text||'').normalize('NFKC').trim())||confirmsBuyerTerms(m,rows,anchor))&&Date.parse(m.sent_at)>anchor&&Date.parse(m.sent_at)>=now-MANUAL_TERMS_TTL_MS&&Date.parse(m.sent_at)<=now+2000);
 if(!row)return null;
 return {task_id:state.task_id,scope:binding(identity),message_id:row.message_id,at:Date.parse(row.sent_at),transactions_authorized:false,source:operatorMessageSource(row)};
}
export function rememberHumanTerms(state,identity,now=Date.now()){
 const proof=humanTermsBoundary(state,identity,now);if(proof)state.manual_terms_boundary=proof;return proof;
}
// Which outbound content is constrained by manual terms. Two axes only:
// A new/changed price or discount, or a new delivery condition. Payment
// verification, issuance progress, pickup instructions and after-sale answers
// carry neither axis and are NOT manual-terms content. A price statement needs
// the operator quote to verify it; without a context to prove that echo, the
// caller must treat it as constrained (never relax authorization blind).
export function manualTermsCommand(command,type,context={}){
 const {state,identity,now=Date.now()}=context||{};
 if(!command||typeof command!=='object')return false;
 if(['reprice_ready','taobao_reprice_ready','taobao_payment_ready','second_quote'].includes(command.notice_kind))return true;
 // The dedicated manual-quote reply is validated structurally by the authorize
 // gate; manual-term scanning must not double-block it.
 if(command.reply_kind==='manual_quote')return false;
 if(['reprice','reprice_trade','goods_card'].includes(type))return true;
 if(type==='image')return !!(command.offer_id||command.seat_reference||command.checkout_guide);
 if(type!=='text'||command.notice_kind)return false;
 if(command.offer_id||command.seat_reference||command.checkout_guide||['seat_offer','seat_reference'].includes(command.reply_kind))return true;
 const analysis=manualTermsTextAnalysis(command.text);
 if(!analysis.price_intent&&!analysis.delivery_condition&&!analysis.claims.length)return false;
 if(!state||!identity)return true;
 const proof=humanTermsBoundary(state,identity,now);
 if(!proof)return true;
 return !manualQuoteEcho({state,identity,text:command.text,proof,command,now}).ok;
}

// Official sender observations can invalidate an already queued draft without
// guessing the content, seats or price of the human message.
export function manualReplySuperseded(state,identity,command,type,sourceCreated){
 const c=state?.manual_reply_cutoff;
 return !!c&&c.task_id===state.task_id&&command.task_id===state.task_id&&c.scope===JSON.stringify([identity?.platform,identity?.tenant_id,identity?.shop_id,identity?.buyer_id,identity?.chat_id])&&Number.isFinite(c.at)&&Number.isFinite(sourceCreated)&&sourceCreated<=c.at&&manualTermsCommand(command,type);
}
