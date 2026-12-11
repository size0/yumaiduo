import {purchaseCard} from './operator-policy.mjs';
import {offerPurchaseProduct} from './inbound-product.mjs';
import {checkoutQuestion} from './checkout-guide.mjs';

const optionOf = offer => offer?.options?.[0];
const seatKey = option => [...(option?.seat_ids || [])].map(String).sort();
const money = (option, key) => option?.[key] ?? option?.total_price_cents;

// Actual transaction terms only. Two offers with these identical terms are the
// same deal, even if a new task/requirement id was created for a fresh image.
export function sameOfferTerms(a, b) {
  if (!a || !b || String(a.provider) !== String(b.provider) ||
      String(a.showtime_id) !== String(b.showtime_id)) return false;
  const ao = optionOf(a), bo = optionOf(b);
  if (!ao || !bo || ao.quantity !== bo.quantity || String(ao.label) !== String(bo.label) ||
      ao.total_price_cents !== bo.total_price_cents ||
      ao.names?.length !== ao.quantity || bo.names?.length !== bo.quantity) return false;
  if (JSON.stringify(seatKey(ao)) !== JSON.stringify(seatKey(bo))) return false;
  const as = ao.quote?.channel_settlement || {}, bs = bo.quote?.channel_settlement || {};
  return money({ ...as, total_price_cents: ao.total_price_cents }, 'buyer_total_fen') ===
         money({ ...bs, total_price_cents: bo.total_price_cents }, 'buyer_total_fen') &&
         money({ ...as, total_price_cents: ao.total_price_cents }, 'card_total_fen') ===
         money({ ...bs, total_price_cents: bo.total_price_cents }, 'card_total_fen');
}

// Delivery evidence for an offer that the buyer has already seen. It is either
// a previously delivered identical offer, or the succeeded quote-text command
// for an identical offer. The command path covers quote texts that were sent
// but whose offer row was not marked delivered because the event also carried
// an acknowledgement.
export function offerDeliveryEvidence(store, scope, state, offer) {
  if (!offer || offer.options?.length !== 1) return null;
  // The requested offer's own quote text can already be delivered even when the
  // offer row is still queued (the event also carried an acknowledgement). This
  // is the strongest evidence and must be checked before prior offers.
  for (const row of store.db.prepare("SELECT id,event_id,body,receipt FROM commands WHERE scope=? AND type='text' AND status='succeeded' AND json_extract(body,'$.offer_id')=? ORDER BY created DESC LIMIT 4").all(scope, offer.offer_id)) {
    let body, receipt;
    try { body = JSON.parse(row.body); receipt = JSON.parse(row.receipt || '{}'); } catch { continue; }
    if (String(body.offer_id) !== String(offer.offer_id)) continue;
    if (body.notice_kind || body.reply_kind === 'card_terms') continue;
    if (receipt.status !== 'succeeded' || typeof receipt.message_id !== 'string' || !receipt.message_id) continue;
    if (!Number.isFinite(Date.parse(receipt.observed_at))) continue;
    const source = offer.source_message_id || String(row.event_id || '').slice(String(scope).length + 1) || null;
    return { offer, delivered_at: receipt.observed_at, source_message_id: source, command_id: row.id, own_quote: true };
  }
  const candidates = (state.offers || []).filter(o => o.offer_id !== offer.offer_id &&
    o.options?.length === 1 && sameOfferTerms(o, offer));
  for (const prior of candidates) {
    const at = Date.parse(prior.delivered_at);
    if (prior.status === 'delivered' && Number.isFinite(at)) {
      return { offer: prior, delivered_at: prior.delivered_at, source_message_id: prior.source_message_id || null, command_id: null };
    }
  }
  const rows = store.db.prepare("SELECT id,event_id,body,receipt,created FROM commands WHERE scope=? AND type='text' AND status='succeeded' ORDER BY created DESC LIMIT 64").all(scope);
  for (const row of rows) {
    let body;
    try { body = JSON.parse(row.body); } catch { continue; }
    if (!body?.offer_id || body.notice_kind || body.reply_kind === 'card_terms') continue;
    const prior = candidates.find(o => o.offer_id === body.offer_id);
    if (!prior) continue;
    let receipt;
    try { receipt = JSON.parse(row.receipt || '{}'); } catch { continue; }
    if (receipt.status !== 'succeeded' || typeof receipt.message_id !== 'string' || !receipt.message_id) continue;
    if (!Number.isFinite(Date.parse(receipt.observed_at))) continue;
    const source = prior.source_message_id ||
      String(row.event_id || '').slice(String(scope).length + 1) || null;
    return { offer: prior, delivered_at: receipt.observed_at, source_message_id: source, command_id: row.id };
  }
  return null;
}

// A checkout question schedules the existing semantic confirmation verifier.
// It is not itself purchase, payment, seat-change or send authority.
export function pddCheckoutTarget(identity, state, message, config, now = Date.now(), deliveryOf = () => null) {
  const text = String(message.text || '').normalize('NFKC').trim(), h = state.conversation_observation;
  const intent = checkoutQuestion(text) || /(?:怎么|如何|怎样).{0,3}(?:付款|支付|下单|购买|拍|买)/u.test(text)
    || /^(?:对的|是的|可以|好的?|行|就这(?:个|两个|组)?)[，,。.!！?？\s]*$/u.test(text);
  // An order context from a previous inquiry is historical evidence; it must not
  // block a purchase confirmation for the current inquiry. Keep bound/current
  // order signals (bound_order/order_lookup/order_notice/after_sale) blocking.
  const taskStart = Math.min(...(state.offers || []).filter(o => o.task_id === state.task_id)
    .map(o => Date.parse(o.created_at)).filter(Number.isFinite));
  const orderContextRelevant = !!state.order_context && Number.isFinite(taskStart) &&
    Date.parse(state.order_context.selected_at) >= taskStart;
  if (identity?.platform !== 'pinduoduo' || !intent || message.origin || message.kind || message.order_id || message.image || message.image_url
    || /已付|付完|付款了|支付了|买完|已经买|已下单|拍下了|已拍|不要|不用|不买|先不|不行|不可以|取消|退款|换|改|再看看|仅.{0,3}问|只是问/u.test(text)
    || state.human || state.manual_terms_boundary?.task_id === state.task_id || state.confirmed_purchase
    || state.confirmation && (state.confirmation.purchase_confirmed !== false || state.confirmation.message_id === message.id)
    || ['bound_order', 'order_lookup', 'order_notice', 'after_sale_context'].some(k => state[k])
    || orderContextRelevant
    || Object.values(state.operations || {}).some(o => ['pending', 'running', 'unknown', 'succeeded'].includes(o.status))
    || [state.price_probe, ...(state.probe_history || [])].some(p => p && ['pending', 'running', 'unknown', 'price_ready'].includes(p.status))) return null;
  const age = now - Date.parse(h?.captured_at);
  if (h?.status !== 'verified' || h.task_id !== state.task_id || h.selection_coverage_complete !== true
    || h.order_associations?.complete !== true || h.order_associations.order_ids?.length !== 0
    || !Number.isFinite(age) || age < -2000 || age > 30000 || !Number.isFinite(message.received_at)) return null;
  const last = h.messages?.at(-1), sent = Date.parse(last?.sent_at);
  if (last?.direction !== 'inbound' || last.sender !== 'buyer' || last.type !== 'text' || last.order_id
    || String(last.text || '').normalize('NFKC').trim() !== text || !Number.isFinite(sent) || Math.abs(sent - message.received_at) > 30000) return null;

  const candidates = (state.offers || []).filter(o => o.task_id === state.task_id &&
    o.requirement_version === state.requirement_version && Date.parse(o.expires_at) > now && o.options?.length === 1)
    .map(o => {
      const delivery = o.status === 'delivered'
        ? { delivered_at: o.delivered_at, source_message_id: o.source_message_id, command_id: null }
        : deliveryOf(o);
      return delivery && Number.isFinite(Date.parse(delivery.delivered_at)) ? { offer: o, delivery } : null;
    }).filter(Boolean);
  if (!candidates.length) return null;
  // Multiple re-quotes are acceptable only when they are the same deal.
  if (!candidates.every(c => sameOfferTerms(candidates[0].offer, c.offer))) return null;
  const chosen = candidates.sort((a, b) => Date.parse(b.offer.created_at || 0) - Date.parse(a.offer.created_at || 0))[0];
  const offer = chosen.offer, delivered = Date.parse(chosen.delivery.delivered_at), option = offer.options[0];
  if (!Number.isFinite(delivered) || message.received_at <= delivered || offer.source_message_id === message.id
    || !Number.isSafeInteger(option.total_price_cents) || option.total_price_cents <= 0 || option.names?.length !== option.quantity
    || state.seat_reference?.prior_offer_ids?.includes(offer.offer_id)
    || h.messages.some(m => m.sender === 'human_or_other' && Date.parse(m.sent_at) > delivered)) return null;
  if (state.confirmation && (state.confirmation.offer_id !== offer.offer_id || state.confirmation.option !== option.label || state.confirmation.bound_order_id)) return null;
  const card = purchaseCard(identity, offer, option, offerPurchaseProduct(offer, config.channel_purchase));
  return card && !card.blocked ? { offer_id: offer.offer_id, option: option.label } : null;
}
