import {MANUAL_TERMS_TTL_MS,manualQuoteEcho} from './manual-terms-purpose.mjs';
// Candidate authorize for a reply that repeats the shop's own quote. It does not
// bypass the guard: it proves the reply is the same quote, still current, and
// still allowed, then lets the normal guard evaluation pass.
//
// The manual quote has its own validity window (MANUAL_TERMS_TTL_MS) and it is
// fully independent from the reception takeover window: taking over a
// conversation never extends a price, and a price expiry never ends a takeover.
export function manualQuoteFollowAllowed({state,identity,body,now=Date.now(),sessionHuman=false}={}){
  if(!body||body.reply_kind!=='manual_quote_follow')return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};
  if(sessionHuman)return {allowed:false,code:'HUMAN_TAKEOVER'};
  const boundary=state?.manual_terms_boundary;
  if(!boundary||boundary.transactions_authorized!==false)return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};
  if(boundary.message_id!==body.manual_quote_message_id)return {allowed:false,code:'MANUAL_TERMS_PRIORITY',reason:'quote_mismatch'};
  if(!Number.isFinite(boundary.at)||boundary.at>now+2000||now-boundary.at>MANUAL_TERMS_TTL_MS)return {allowed:false,code:'MANUAL_TERMS_PRIORITY',reason:'quote_expired'};
  const echo=manualQuoteEcho({state,identity,text:body.text,proof:boundary,command:body,now});
  if(!echo.ok)return {allowed:false,code:'MANUAL_TERMS_PRIORITY',reason:echo.code};
  return {allowed:true,code:'MANUAL_QUOTE_FOLLOW'};
}
