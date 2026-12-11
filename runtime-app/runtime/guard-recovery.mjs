// Guard refusal -> recovery action. Replaying the same command is only safe when
// nothing was sent and the failure is transport-level.
const TRANSPORT=new Set(['TIMEOUT','ETIMEDOUT','ECONNRESET','ECONNREFUSED','FETCH_FAILED','UPSTREAM_TIMEOUT','TICKET_CONNECTION_FAILED','CUSTOMER_AGENT_HTTP_500','CUSTOMER_AGENT_HTTP_502','CUSTOMER_AGENT_HTTP_503','CUSTOMER_AGENT_HTTP_504']);
const TERMINAL=new Set(['HUMAN_TAKEOVER','RECEPTION_DISABLED','PAYMENT_WARNING_OBSOLETE','GENERIC_CLOSING_DISABLED','MANUAL_OR_TERMINAL_ORDER_GUARD','CARD_RETRY_EVIDENCE_INVALID']);
// Refusals that mean "the business task itself must be redone", not "resend this text".
const REBUILD=new Set(['STALE_DATA','ORDER_OBSERVATION_CHANGED','BUYER_SEATS_MISMATCH','PURCHASE_CONFIRMATION_REQUIRED','PAYMENT_WARNING_UNVERIFIED','MANUAL_TERMS_PRIORITY','QUOTE_SHOW_CHANGED','SHOW_NOT_CURRENT','REFRESH_SEATS']);
const TRANSACTION=new Set(['reprice','ship','goods_card']);
export function recoveryPlan({type,code,attempted=false,attempt=0,maxAttempts=3}={}){
  const kind=String(type||''),c=String(code||'');
  // A side effect may already exist. Stopping the send must never stop the check,
  // not even when the refusal itself is terminal (takeover, closed reception).
  if(TRANSACTION.has(kind)&&attempted)return {action:'verify',reason:'side_effect_possible'};
  // Any attempted send whose result is unknown must be checked first: a timeout
  // or 5xx does not prove the platform rejected it.
  if(attempted&&(TRANSPORT.has(c)||/TIMEOUT|UNAVAILABLE|UNCONFIRMED/u.test(c)))return {action:'verify',reason:'delivery_unknown'};
  if(TERMINAL.has(c))return {action:'cancel',reason:'terminal'};
  if(c==='NEWER_BUYER_MESSAGE')return {action:'cancel',reason:'superseded'};
  if(TRANSACTION.has(kind))return {action:'cancel',reason:'transaction_not_replayable'};
  if(REBUILD.has(c))return {action:'requeue_event',reason:'rebuild_business_task'};
  if(TRANSPORT.has(c)||/TIMEOUT|UNAVAILABLE|UNCONFIRMED/u.test(c)){
    if(attempt>=maxAttempts)return {action:'review',reason:'retry_budget_exhausted'};
    return {action:'retry',reason:'transport'};
  }
  return {action:'review',reason:'unknown_refusal'};
}