import {createHash} from 'node:crypto';
import {offerReply} from './delivery.mjs';
import {offerExpired} from './offer-validity.mjs';

export const quoteAckEpoch=Date.now();
const hash=v=>createHash('sha256').update(v).digest('hex');
const normalize=v=>String(v||'').normalize('NFKC').replace(/[\s，,。、《》()]/gu,'');
const core=o=>offerReply({...o,options:o.options.map(p=>({...p,label:'selected',quote:{...p.quote,availability_pending:false}}))}).split('\n').slice(0,2).join('\n');
const terms=o=>JSON.stringify([o.task_id,o.requirement_version,o.provider,o.showtime_id,o.show,o.options.map(p=>[p.quantity,p.total_price_cents,p.seat_ids,p.names])]);
function matchesCompactXianyuQuote(offer,text){
 const option=offer.options[0],show=offer.show;
 const [header,seats]=core(offer).split('\n');
 const hall=show.hall_name.replace(/[(（](?:4K|激光|数字|杜比全景声|Atmos)(?:[,，、 ]+(?:4K|激光|数字|杜比全景声|Atmos))*[)）]$/iu,'');
 const heads=new Set([header,header.slice(0,-show.hall_name.length)+hall]);
 const labels=['',...(option.label==='selected'?[]:[option.label+'方案',option.label+'：'])];
 const count=['','一','两','三','四','五','六'][option.quantity]||option.quantity;
 const tails=['', '这'+count+'张可以吗？','需要的话直接拍下，我这边改价后您再付款。'];
 const value=normalize(text);
 for(const head of heads)for(const prefix of ['', '已报过价：'])for(const label of labels)for(const tail of tails)
  if(value===normalize(prefix+head+label+seats+tail))return true;
 return false;
}

export function matchesQuoteText(offer,text,{compactXianyu=false}={}){
 if(offer.options?.length!==1||!offer.show?.cinema_name||!offer.show.film_name||!offer.show.hall_name||!Number.isFinite(offer.show.start_time_ms))return false;
 const p=offer.options[0];
 const actual=normalize(text),base=normalize(core(offer));
 const tails=['','要的话请先拍下，暂时不要付款，我这边改好价您再付。','确认无误后拍下，先不要付款，我这边改好价您再付。','请先拍下，暂时不要付款，我这边改价后您再付款。'];
 return Number.isSafeInteger(p.total_price_cents)&&p.total_price_cents>0&&p.seat_ids?.length===p.quantity&&p.names?.length===p.quantity&&
  (actual===normalize(offerReply(offer))||tails.some(t=>actual===base+normalize(t))||compactXianyu&&matchesCompactXianyuQuote(offer,text));
}
export function rememberCheckoutNoticeAck(state,row,result){
 const b=JSON.parse(row.body);
 if(row.type!=='text'||row.status!=='succeeded'||result.status!=='succeeded'||!result.message_id||b.notice_kind!=='purchase_terms'||!b.order_id||typeof b.text!=='string')return false;
 const saved={message_id:result.message_id,order_id:b.order_id,text_sha256:hash(b.text)};
 state.checkout_notice_acks=[...(state.checkout_notice_acks||[]).filter(x=>x.message_id!==saved.message_id),saved].slice(-20);return true;
}
export function checkoutNoticeMatches(state,row,orderId){return (state.checkout_notice_acks||[]).some(x=>x.order_id===orderId&&x.message_id===row.message_id&&x.text_sha256===hash(row.text||''));}
export function attachQuoteAck(state,row,result,{now=Date.now(),epoch=quoteAckEpoch}={}){
 const b=JSON.parse(row.body);
 if(row.type!=='text'||row.status!=='succeeded'||result.status!=='succeeded'||typeof result.message_id!=='string'||!result.message_id||
  row.created<epoch||b.notice_kind||b.presentation_only||b.reply_kind==='manual_quote'||b.task_id!==state.task_id||b.requirement_version!==state.requirement_version||
  state.after_sale_context||state.order_lookup||(state.operations||[]).some(o=>['pending','running','unknown','succeeded'].includes(o.status))||
  [state.bound_order,...(state.related_orders||[])].some(f=>f&&(f.paid||f.paid_at||f.after_sale_pending||[2,3,4,5,6].includes(f.status))))return false;
 const offers=(state.offers||[]).filter(o=>o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&!o.reference_only&&!o.alternative_for?.length&&
  ['queued','delivered'].includes(o.status)&&!offerExpired(o,now)&&(!b.offer_id||o.offer_id===b.offer_id)&&
    matchesQuoteText(o,b.text,{compactXianyu:!b.offer_id&&b.identity?.platform==='xianyu'&&b.identity.shop_id==='2313315754'}));
 if(!offers.length||new Set(offers.map(terms)).size!==1)return false;
 const original=offers.at(-1),evidence={command_id:row.id,message_id:result.message_id,text_sha256:hash(b.text),terms_sha256:hash(terms(offers.at(-1))),command_created_at:row.created,ack_at:now};
 if(b.offer_id){original.text_delivery_evidence=evidence;return true;}
 const id='quote-ack-'+hash(row.id);
 if(state.offers.some(o=>o.offer_id===id))return false;
 state.offers.push({...structuredClone(original),offer_id:id,status:'delivered',created_at:new Date(row.created).toISOString(),delivered_at:new Date(now).toISOString(),
  source_message_id:undefined,delivery_source_offer_id:original.offer_id,text_delivery_evidence:evidence,presentation_basis:'exact_plain_quote_ack'});
 return true;
}

// A queue acknowledgement or a separate reply on the same inbound event is
// not a delivery part of this offer.
export function xianyuQuotePartsDelivered(store,row,body){
 const parts=store.db.prepare(`SELECT type,status,receipt FROM commands WHERE scope=? AND event_id=?
  AND type IN ('text','image') AND json_extract(body,'$.offer_id')=?
  AND json_extract(body,'$.task_id')=? AND json_extract(body,'$.requirement_version')=?`)
  .all(row.scope,row.event_id,body.offer_id,body.task_id,body.requirement_version);
 return parts.length===body.delivery_parts&&parts.filter(part=>part.type==='text').length===1&&
  parts.every(part=>part.status==='succeeded'&&!!JSON.parse(part.receipt||'{}').message_id);
}

// A verified platform history timestamp may predate receipt persistence. Never
// infer send time from an opaque platform message ID or a polling timestamp.
export function quoteDeliveredAt(offer,history){
 const ack=offer.text_delivery_evidence,recorded=Date.parse(offer.delivered_at);
 if(!ack)return recorded;
 if(ack.terms_sha256!==hash(terms(offer)))return NaN;
 const row=history?.messages?.find(m=>m.message_id===ack.message_id&&m.direction==='outbound'&&m.sender==='agent'&&m.type==='text'&&hash(m.text||'')===ack.text_sha256);
 const sent=Date.parse(row?.sent_at);
 return Number.isFinite(sent)&&sent>=ack.command_created_at&&sent<=ack.ack_at+2000?Math.min(recorded,sent):recorded;
}

export function compactSeatSelection(message,state){
 if(message?.origin||state.request?.quantity!=null||state.request?.selected_seats?.length)return null;
 const m=/^第?(\d{1,2})\s*[-－—]\s*(\d{1,3})[。！!\s]*$/u.exec(String(message.text||'').trim());
 return m&&Number(m[1])>0&&Number(m[2])>0?{selected_seats:[`${Number(m[1])}排${Number(m[2])}座`],quantity:1,requested_row:''}:null;
}
