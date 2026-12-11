import {createHash} from 'node:crypto';
export const PDD_ON_QUOTE_CARD_VERSION=1;
// This marker is issued only by the fresh-quote producer. It never grants
// payment, seat substitution, ticketing, shipment, or an UNKNOWN retry.
export function onQuoteCard(card){
 return card?.identity?.platform==='pinduoduo'&&card.pdd_on_quote_card_version===PDD_ON_QUOTE_CARD_VERSION;
}
export function freshQuoteCard(identity,event,offer,startedAt,quotedOffer){
 return identity?.platform==='pinduoduo'&&quotedOffer===true&&Number.isFinite(event?.created)&&event.created>=startedAt&&
  Number.isFinite(Date.parse(offer?.created_at))&&Date.parse(offer.created_at)>=startedAt;
}
export function cardOfferSignature(offer,option){
 return createHash('sha256').update(JSON.stringify([offer?.offer_id,offer?.task_id,offer?.requirement_version,offer?.provider,
  offer?.showtime_id,offer?.show?.cinema_id,offer?.show?.start_time_ms,option?.label,option?.quantity,
  option?.seat_ids,option?.names,option?.total_price_cents,option?.quote?.total_price_cents])).digest('hex');
}
export function quoteCardOfferCurrent(card,state,offer){
 return onQuoteCard(card)&&!!state&&!!offer&&['queued','delivered'].includes(offer.status)&&
  offer.offer_id===card.offer_id&&offer.task_id===state.task_id&&offer.requirement_version===state.requirement_version&&
  card.requirement_version===state.requirement_version&&offer.options?.some(o=>o.label===card.option&&cardOfferSignature(offer,o)===card.quote_card_offer_sha256);
}
export function cardQuoteAcknowledged(offer){
 const e=offer?.card_delivery_evidence;
 return !!e&&typeof e.message_id==='string'&&!!e.message_id&&offer.options?.some(o=>cardOfferSignature(offer,o)===e.offer_sha256);
}
// Used inside the existing predecessor query; only the ordinary presentation
// of THIS offer (and its waiting ACK) is independent of a new order-link card.
export const INDEPENDENT_QUOTE_CARD_SQL=` AND NOT coalesce(
 c.type='goods_card' AND json_extract(c.body,'$.identity.platform')='pinduoduo'
 AND json_extract(c.body,'$.pdd_on_quote_card_version')=1
 AND json_extract(c.body,'$.source_event_id')=c.event_id AND p.scope=c.scope
 AND p.type IN ('text','image') AND json_extract(p.body,'$.notice_kind') IS NULL
 AND json_extract(p.body,'$.order_id') IS NULL AND json_extract(p.body,'$.delivery_kind') IS NULL
 AND (json_extract(p.body,'$.offer_id')=json_extract(c.body,'$.offer_id') OR json_extract(p.body,'$.reply_kind')='queued_ack'),0)`;
export const INDEPENDENT_CARD_TERMS_SQL=` AND NOT coalesce(
 c.type='text' AND json_extract(c.body,'$.identity.platform')='pinduoduo'
 AND json_extract(c.body,'$.pdd_on_quote_card_version')=1 AND json_extract(c.body,'$.reply_kind')='card_terms'
 AND EXISTS(SELECT 1 FROM commands card WHERE card.id=json_extract(c.body,'$.source_command_id')
  AND card.scope=c.scope AND card.event_id=c.event_id AND card.type='goods_card' AND card.status='succeeded'
  AND json_extract(card.body,'$.pdd_on_quote_card_version')=1
  AND json_extract(card.receipt,'$.status')='succeeded' AND length(json_extract(card.receipt,'$.message_id'))>0)
 AND p.scope=c.scope AND p.type IN ('text','image') AND json_extract(p.body,'$.notice_kind') IS NULL
 AND json_extract(p.body,'$.order_id') IS NULL AND json_extract(p.body,'$.delivery_kind') IS NULL
 AND (json_extract(p.body,'$.offer_id')=json_extract(c.body,'$.offer_id') OR json_extract(p.body,'$.reply_kind')='queued_ack'),0)`;
// Order-link delivery must not become a new prerequisite for the quote itself.
export const INDEPENDENT_QUOTE_PRESENTATION_SQL=` AND NOT coalesce(
 c.type IN ('text','image') AND json_extract(c.body,'$.identity.platform')='pinduoduo'
 AND json_extract(c.body,'$.pdd_on_quote_presentation_version')=1
 AND json_extract(c.body,'$.presentation_policy')='quote-preview-20261204-r1'
 AND p.scope=c.scope AND json_extract(p.body,'$.pdd_on_quote_card_version')=1
 AND json_extract(p.body,'$.offer_id')=json_extract(c.body,'$.offer_id')
 AND (p.type='goods_card' OR (p.type='text' AND json_extract(p.body,'$.reply_kind')='card_terms')),0)`;
