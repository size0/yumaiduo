import {onQuoteCard,freshQuoteCard,quoteCardOfferCurrent,cardOfferSignature} from './pdd-on-quote-card.mjs';
import {annotateOwnRepriceState,ownRepriceStateNotice} from './own-reprice-notice.mjs';
import {reconcileOwnTerms} from './own-terms-receipt.mjs';
import {closingLoop,paymentWarningSnapshot,duplicatePaymentWarning,paymentWarningStillCurrent,paymentWarningContextCurrent} from './conversation-finalization.mjs';
import {enableAgentInquiry,agentInquiry} from './agent-inquiry.mjs';
import {prepareRecognitionRead} from './recognition-read-ahead.mjs';
import {quotePauseHistory} from './quote-pause-history.mjs';
import {pairedImagePreparation} from './paired-media.mjs';
import {localLedgerTick} from './local-ledger-sync.mjs';
import {createQuoteSendHistory} from './quote-send-history.mjs';
import {createManualPaidHandoff} from './manual-paid-handoff.mjs';
import {ensureVerifiedPaidSelection,requestVerifiedPaidSelection,bindVerifiedPaidSelection} from './verified-paid-selection.mjs';
import {inquiryProbeEntryAllowed,inquiryProbeAllowed,checkInquiryProbeCurrent} from './inquiry-probe-policy.mjs';
import {humanTermsBoundary,rememberHumanTerms,manualTermsCommand,manualReplySuperseded} from './human-terms-boundary.mjs';
import {manualTermsReplyGate} from './manual-terms-purpose.mjs';
import {reconcileUnknownTicketLink} from './unknown-link-reconcile.mjs';
import {staleInquiryReply,inquiryRead} from './inquiry-freshness.mjs';
import {pddQuoteRetry} from './pdd-quote-followup.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {messageIngressExpired} from './message-ingress.mjs';
import {verifyRecognitionScene} from './recognition-scene.mjs';
import {ensureFreshFulfillment,activateFreshFulfillment,freshOnlyShop} from './fresh-fulfillment.mjs';
import {promoteSubmittedBinding} from './submitted-order-binding.mjs';
import {attachQuoteAck,rememberCheckoutNoticeAck,xianyuQuotePartsDelivered} from './plain-quote-ack.mjs';
import {checkoutGuidePart,checkoutGuideCaption,checkoutGuideHash,authorizeCheckoutGuide,pddCheckoutReply} from './checkout-guide.mjs';
import {ownSubmittedTermsEvent} from './internal-notice-event.mjs';
import {createPaymentStateRefresh,createRepriceAmountReview,paymentReadRateLimited,recordCheckoutReview} from './payment-state-refresh.mjs';
import {cardCheckoutTerms,cardCommandKey,cardRetryDelay,purchaseCardPlacement,pddQuoteShop,shortPddOrder,verifiedCardRetry,sameQuoteCardFollowup,quoteOnlyFollowup} from './channel-purchase.mjs';
import {sameSeats} from './offer-image.mjs';
import {createManualOrders,pddObservation,xianyuObservation,restrictObservedOrder} from './manual-orders.mjs';
import {matchingPurchase} from './purchase-continuity.mjs';
import {calendarReply,configuredCheckoutReply,duplicatePlainReply,duplicateFormalQuote,guardMissingOrderClaim,guardPendingPriceClaim} from './reply-consistency.mjs';
import {duplicateHumanAcknowledgement,retiredHumanClosingReply} from './human-continuation.mjs';
import {pddOrderPriceReference,pddOrderPriceReply} from './pdd-order-price-reply.mjs';
import {contextImageCurrent} from './context-image.mjs';
import {completedObservation,completedOrderReply,unknownRepriceRows} from './completed-order-observation.mjs';
import {manualTicketCandidate} from './manual-ticket-context.mjs';
import {createPurchasePaidNotices,MANUAL_BACKLOG_CUTOFF,backlogReplyHeld} from './purchase-paid-notice.mjs';
import {automaticPresentationRecovery,recoverPresentation,queueRecoveredPresentation,presentationRecoveryIds} from './presentation-recovery.mjs';
import {sameRepriceReminder} from './reprice-reminder.mjs';
import {reconcileCompletedOrder} from './reconcile-completed-order.mjs';
import {paidOffer,bindPaidOffer} from './paid-order-anchor.mjs';
import {submittedOrderOffer,adoptSubmittedSelection,continuationProvider,renewSubmittedLiangpiao,manualPriceNotice} from './order-card-confirmation.mjs';
import {ensureTerminalOrders,recordTerminal,terminalFacts,terminalRecord,observeCloseCard,verifiedCloseNotice} from './terminal-orders.mjs';
import {resolveAgentConfig,publicEffectiveSettings,publicAgentConfig} from './effective-config.mjs';
import {guardFollowupReply} from './followup-facts.mjs';
import {followupDeliveryEvidence} from './followup-delivery-evidence.mjs';
import {createHash} from 'node:crypto';
import {readMemberInventory} from './member-inventory.mjs';
import {safeDiagnostic} from './safe-diagnostic.mjs';
import {readWithRecovery} from './order-read-recovery.mjs';
import {createReceiptEffects,manuallyDeliveredImage} from './receipt-effects.mjs';
import {createSendOutcomeReview} from './send-outcome-review.mjs';
import {recoveryTick,verifyTick,sweepCommandLifetimes} from './event-recovery.mjs';
import {failureNotice} from './failure-notice.mjs';
import {attachLastChannelNotice} from './channel-order-notice.mjs';
import {offerExpired,offerExpiresAt,sameSeatQuoteConflict} from './offer-validity.mjs';
import {platformNotice} from './platform-notice.mjs';
import {frozenOffer} from './ledger.mjs';
import {activeConversationOrderId,selectOrderObservation,mergeOrderObservation,rememberOrderLookupFailure,observedOrder,afterSaleActive,newInquiryApproved,sameOrderIdentity,verifiedOrder} from './order-context.mjs';
import {receptionAllowed,manualRequested,purchaseCard} from './operator-policy.mjs';
import {validatePurchaseContext,offerPurchaseProduct} from './inbound-product.mjs';
import {nightNotice,deliveryDelay,quoteRestriction,extraConfirmationRequired,verifiedTicketPayment} from './feature-policy.mjs';
import {createReminders,reminderPolicy} from './reminders.mjs';
import {createShipping} from './shipping.mjs';
import {createGreetings} from './greetings.mjs';
import {createLiangpiaoFulfillment} from './liangpiao-fulfillment.mjs';
import {completedOrderScene} from './repeat-inquiry.mjs';
import {checkCompletedInquiry} from './completed-inquiry-guard.mjs';
import {ticketEvidence,ticketCandidates,verifySupplierTicket} from './ticket-evidence.mjs';
import {createTicketGuide} from './ticket-guide.mjs';
import {createOffshelfReply} from './offshelf-reply.mjs';
import {createOrderIntercept} from './order-intercept.mjs';
import {createOrderResolution} from './order-resolution.mjs';
import {offerDeliveryEvidence} from './pdd-checkout-intent.mjs';
import {createVirtualShipment} from './virtual-shipment.mjs';
import {createHumanPause} from './human-pause.mjs';
import {assertQuoteRoute,wandaRouteRestriction} from './quote-route.mjs';
import {partialConversation,observeConversation,deliveryContext,isShippingNotice,pendingTicketClaim,postDeliveryReply} from './conversation-observation.mjs';
import {xianyuShopAllowed} from './xianyu-shops.mjs';
import {createOrderOwnership,afterSaleHeld} from './order-ownership.mjs';
import {quoteCostFloor,discountedQuote,reapplySecondQuote,secondOfferText} from './second-quote.mjs';
import {retainWandaPrices} from '../business/wanda-price-memory.mjs';
import {publicOriginalRecognition as recognitionView} from './recognition.mjs';
import http from 'node:http';
import {mkdir,readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {RuntimeStore,checkIdentity,scopeKey,trialIdentity} from './store.mjs';
import {signedCall,verifyInternal,customerBusiness} from './backend.mjs';
import {runCustomerTurn,newCustomerState,buildCustomerPolicy,applyCustomerRequestPatch} from './customer.mjs';
import {applyBuyerCityCorrection,cityCorrectionEpoch,assertCityReference} from './buyer-city-correction.mjs';
import {imageContent} from '../business/local-plugin.mjs';
import {createTicketGateway} from '../business/ticket-gateway.mjs';
import {createChatProvider} from '../core/chat-provider.mjs';
import {modelFetch} from './model-fetch.mjs';
import {consultationAllowed} from './conversation-controls.mjs';
import {claimReceptionEvent,collectReceptionText} from './reception-window.mjs';
import {queuedAckDecision,queuedAckSendGate,cancelQueuedAck,delayedQueuedAckDecision,LONG_TASK_MS,IMAGE_ACK_MS} from './queued-ack.mjs';
import {isBudgetFailure,planBudgetFailure,budgetFallbackGate,cancelBudgetFallback,budgetRecoveryTick} from './model-budget.mjs';
import {normalizeSeats} from '../ticketing.mjs';
import {makeWandaQuote} from '../business/wanda-vision.mjs';
import {priceWandaQuote,verifiedFridayPricingContext} from './wanda-pricing.mjs';
import {finalizeChannelOffer,reapplyChannelSettlement,clearChannelSettlementForConcession} from './channel-settlement.mjs';
import {paidNotice} from './notices.mjs';
import {createIssuanceHandoff} from './issuance.mjs';
import {createChannelApi} from './channel-api.mjs';
import {createChannelOrders,pddFacts,reconcileSavedPddShipments,readChannelOrder} from './channel-paid-orders.mjs';
import {manualPriorityQuote,manualPriorityReply,isQuoteOrCheckoutReply} from './human-sale-context.mjs';
import {channelPurchaseReply,guardXianyuRepriceReply} from './channel-purchase.mjs';
import {withoutUnsupportedHumanProgress} from './customer-facing-reply.mjs';
import {createTaobaoCommerce} from './taobao-commerce.mjs';
import {taobaoPickupDelivery,taobaoPurchaseReply,createTaobaoPaymentNotice,createTaobaoTicketLookup} from './taobao-purchase.mjs';
import {applyShippingObservation} from './shipping-observation.mjs';
import {PDD_PAYMENT_FOUND_TEXT,isPaidOrderAcknowledgement,pddPaidConversationOrder,pddDeliveredTicket,
  queuePddWandaNotice,authorizePddWandaNotice,sellerClosingCandidate,sellerClosingKey,authorizeSellerClosing} from './pdd-delivery-notice.mjs';

const secretFrom=async env=>env.YUMAIDUO_WEBHOOK_SECRET||JSON.parse(await readFile(env.YUMAIDUO_SECRET_FILE,'utf8')).webhookSecret;

const rows=data=>Array.isArray(data)?data:data?.records||data?.list||data?.items||data?.rows||[];
export function createRuntimeService({store,env,secret,business=(i,a,v,o)=>customerBusiness(i,a,v,env,o),gatewayFactory=()=>createTicketGateway(env),turn=runCustomerTurn,call=signedCall,imageFetcher=fetch,modelFetcher=modelFetch}){
  const startedAt=Date.now();
  const repriceReview=createRepriceAmountReview({store,startedAt,readOrder:(identity,id)=>readOrder(identity,id,{record:false,auditOnly:true,chatObservation:true})});
  const paidSelectionEpoch=ensureVerifiedPaidSelection(store,startedAt);
  ensureTerminalOrders(store);ensureFreshFulfillment(store);
  const manualOrders=createManualOrders({store});
  let manualPaid;
  store.db.exec('CREATE TABLE IF NOT EXISTS manual_paid_attempts(scope TEXT NOT NULL,order_id TEXT NOT NULL,attempts INTEGER NOT NULL,next_at INTEGER NOT NULL,last_observed INTEGER NOT NULL,status TEXT NOT NULL,PRIMARY KEY(scope,order_id));');
  function reviewShortPddOrder(identity,input){
    if(!pddQuoteShop(identity))return;
    const observed=Date.parse(input.observed_at),scope=scopeKey(identity);
    if(!Number.isFinite(observed)||observed<Date.now()-30000||observed>Date.now()+2000)return;
    let facts;try{facts=pddFacts(input.raw,{allowMissingQuote:true});}catch{return;}
    if(!facts.paid||facts.shipped||facts.shop_id!==identity.shop_id||facts.buyer_id!==identity.buyer_id||facts.paidAt<facts.placed||facts.paidAt>observed)return;
    const matches=[];
    const cards=store.db.prepare("SELECT * FROM commands WHERE scope=? AND type='goods_card' AND status='succeeded' AND created>=? AND created<=?")
      .all(scope,facts.placed-86400000,facts.placed);
    for(const row of cards){
      const card=JSON.parse(row.body),receipt=JSON.parse(row.receipt||'{}');
      const ack=Date.parse(receipt.observed_at);
      const archived=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,card.offer_id);
      if(!archived||!receipt.message_id||receipt.status!=='succeeded'||!Number.isFinite(ack)||ack<row.created||ack>facts.placed||
        offerExpired(JSON.parse(archived.body),facts.placed)||facts.quote_id&&facts.quote_id!==card.quote_id||
        facts.goods_id!==card.payload?.goods_id||facts.sku_id!==card.payload?.sku_id)continue;
      matches.push({row,card});
    }
    // The untagged 1-yuan order is a seller hint only, and only with one possible source card.
    if(matches.length!==1)return;
    const [{row,card}]=matches,quantity=shortPddOrder({...facts,quote_id:card.quote_id},card);
    if(!quantity||card.checkout_chain_version!==1)return;
    const detail={order_id:facts.order_id,quote_id:card.quote_id,...quantity,
      association:facts.quote_id?'official_quote_id':'unique_recent_sku',
      seller_message:`买家已付订单 ${facts.order_id} 只拍了 ${quantity.actual_quantity} 件，本次商品卡需拍 ${quantity.expected_quantity} 件，请核对订单。`};
    recordCheckoutReview(store,{id:'pdd-short:'+scope+':'+facts.order_id,scope,eventId:row.event_id,
      kind:'pdd_quantity',code:'PDD_PAID_QUANTITY_SHORTFALL',detail});
    return detail;
  }
  function recordManualOfficial(identity,input){
    if(!manualPaid)return;
    try{
      const facts=manualPaid.observeOfficialPayment(identity,input),scope=scopeKey(identity),session=store.session(scope);
      reviewShortPddOrder(identity,input);
      if(requestVerifiedPaidSelection(store,identity,facts,paidSelectionEpoch))return;
      let manualState=session?.state;
      if(manualState){const h=manualState.conversation_observation;manualState={...manualState,bound_order:manualState.bound_order?.order_id===facts.order_id?{...manualState.bound_order,...facts}:manualState.bound_order,related_orders:manualState.related_orders?.map(o=>o.order_id===facts.order_id?{...o,...facts}:o),conversation_observation:h?{...h,messages:h.messages?.map(m=>({...m}))}:h};annotateOwnRepriceState(store,scope,identity,manualState);}
      if(facts.status!==2||!facts.paid||facts.after_sale_pending||Date.parse(facts.created_at)<manualPaid.epoch||!manualState||session.human||!humanTermsBoundary(manualState,identity))return;
      const observed=Date.parse(facts.observed_at),at=Date.now(),prior=store.db.prepare('SELECT * FROM manual_paid_attempts WHERE scope=? AND order_id=?').get(scope,facts.order_id);
      if(store.db.prepare('SELECT 1 FROM manual_paid_contracts WHERE scope=? AND order_id=?').get(scope,facts.order_id))return;
      if(prior&&(prior.status!=='waiting'||prior.attempts>=3||prior.next_at>at||observed<=prior.last_observed))return;
      const attempt=(prior?.attempts||0)+1,id='manual-paid-observed:'+identity.platform+':'+facts.order_id+':'+Date.parse(facts.paid_at)+':'+attempt;
      const source=store.db.prepare("SELECT id FROM events WHERE scope=? AND (?!='pinduoduo' OR json_extract(body,'$.message.reply_consumer_id') IS NOT NULL) AND json_extract(body,'$.message.kind') IS NULL AND json_extract(body,'$.message.origin') IS NULL ORDER BY rowid DESC LIMIT 1").get(scope,identity.platform);
      store.db.exec('BEGIN IMMEDIATE');try{
        store.db.prepare("INSERT INTO manual_paid_attempts VALUES(?,?,?,0,?,'queued') ON CONFLICT(scope,order_id) DO UPDATE SET attempts=excluded.attempts,last_observed=excluded.last_observed,status='queued'").run(scope,facts.order_id,attempt,observed);
        const message={id,kind:'manual_paid_observed',origin:'verified_manual_payment',order_id:facts.order_id,...(source?{source_event_id:source.id}:{})},body=JSON.stringify({identity,message}),digest=createHash('sha256').update(body).digest('hex');
        store.db.prepare("INSERT INTO events VALUES(?,?,?,?, 'pending',?,NULL)").run(scope+':'+id,scope,body,digest,at);
        store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}

    }catch(error){store.trace(scopeKey(identity),'manual-paid-observation',{type:'manual_paid_observation_unavailable',code:/^[A-Z_]+$/.test(error.message)?error.message:'MANUAL_PAID_READ_UNAVAILABLE'});}
  }

  let busy=false,syncBusy=false,humanRefreshBusy=false;const humanRefreshAt=new Map(),blacklistCache=new Map();
  const activeScopes=new Set(),sellerClosingStartedAt=Date.now();
  const queuedAckAt=new Map();
  const waitingUntil=new Map();
  store.db.exec('CREATE TABLE IF NOT EXISTS preview_images(preview_id TEXT NOT NULL,message_id TEXT NOT NULL,image_data TEXT NOT NULL,PRIMARY KEY(preview_id,message_id));');
  store.db.exec('CREATE TABLE IF NOT EXISTS xianyu_reprice_attempts(command_id TEXT PRIMARY KEY,scope TEXT NOT NULL,order_id TEXT NOT NULL,target_amount_cents INTEGER NOT NULL,attempted_at INTEGER NOT NULL);');
  const internalCall=async(base,path,body,_secret,...rest)=>call(base,path,body,typeof secret==='function'?await secret():secret,...rest);
  const plugin=env.YUMAIDUO_PLUGIN_URL||'http://127.0.0.1:4100';
  async function timedStage(scope,eventId,stage,source,work){
    const started=Date.now();let status='failed';
    try{const result=await work();status='success';return result;}
    finally{store.trace(scope,eventId,{type:'stage_timing',stage,source,status,duration_ms:Date.now()-started});}
  }
  function imageSource(state){
    const source=state?.task_image;
    if(!source||source.task_id!==state.task_id||typeof source.message_id!=='string'||!source.message_id)throw Error('TASK_IMAGE_UNAVAILABLE');
    return {...source,message_id:source.message_id,task_id:source.task_id};
  }
  function imageStillCurrent(state,source){
    return state?.task_id===source.task_id&&state.task_image?.task_id===source.task_id&&state.task_image?.message_id===source.message_id;
  }
  function previewImage(data){
    if(typeof data!=='string'||data.length>7*1024*1024)throw Error('PREVIEW_IMAGE_INVALID');
    const parts=data.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/);
    if(!parts||!parts[2]||Buffer.from(parts[2],'base64').toString('base64')!==parts[2]||Buffer.from(parts[2],'base64').length>5*1024*1024)throw Error('PREVIEW_IMAGE_INVALID');
    return data;
  }
  async function productionImage(scope,getState){
    const source=imageSource(getState());
    if(source.origin==='official_history'){
      if(!contextImageCurrent(getState(),source))throw Error('TASK_IMAGE_CHANGED');
      const identity=JSON.parse(store.db.prepare('SELECT identity FROM sessions WHERE scope=?').get(scope).identity),content=await imageContent(source.image_url,imageFetcher,identity.platform);
      if(!imageStillCurrent(getState(),source)||!contextImageCurrent(getState(),source))throw Error('TASK_IMAGE_CHANGED');return content.image_url.url;
    }
    const row=store.db.prepare('SELECT body FROM events WHERE scope=? AND id=?').get(scope,scope+':'+source.message_id);
    if(!row)throw Error('TASK_IMAGE_UNAVAILABLE');
    const saved=JSON.parse(row.body);
    if(checkIdentity(saved.identity)!==scope||saved.message?.id!==source.message_id||typeof saved.message.image_url!=='string')throw Error('TASK_IMAGE_UNAVAILABLE');
    const content=await imageContent(saved.message.image_url,imageFetcher,saved.identity.platform);
    if(!imageStillCurrent(getState(),source))throw Error('TASK_IMAGE_CHANGED');
    return content.image_url.url;
  }
  async function conversationImage(scope,getState,messageId,eventId){
    const before=getState(),history=before.conversation_observation;
    const image=history?.task_id===before.task_id&&history.status==='verified'?history.messages.find(m=>m.message_id===messageId&&m.sender==='human_or_other'&&m.type==='image'&&m.images?.length===1):null;
    if(!image||!Number.isFinite(Date.parse(image.sent_at))||Date.now()-Date.parse(image.sent_at)>86400000)throw Error('HUMAN_IMAGE_UNVERIFIED');
    const identity=JSON.parse(store.db.prepare('SELECT identity FROM sessions WHERE scope=?').get(scope).identity),task=before.task_id,url=image.images[0];
    const content=await imageContent(url,imageFetcher,identity.platform);
    const current=getState(),latest=store.db.prepare('SELECT id FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
    if(current.task_id!==task||store.session(scope)?.human||latest?.id!==eventId||!current.conversation_observation?.messages.some(m=>m.message_id===messageId&&m.sender==='human_or_other'&&m.images?.[0]===url))throw Error('HUMAN_IMAGE_CONTEXT_CHANGED');
    return {image:content.image_url.url,message_id:messageId,task_id:task};
  }
  function checkTicketImage(scope,getState,source,candidate,eventId){
    const current=getState(),active=manualTicketCandidate(current),latest=store.db.prepare('SELECT id FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
    if(store.session(scope)?.human||!active||latest?.id!==eventId||source.task_id!==active.task_id||source.message_id!==active.image_message_id||candidate.order_id!==active.order_id||candidate.image_message_id!==active.image_message_id)throw Error('MANUAL_TICKET_CONTEXT_CHANGED');
  }
  function checkConversationImage(scope,getState,source,eventId){
    const session=store.session(scope),current=getState(),latest=store.db.prepare('SELECT id FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
    if(!source||current.task_id!==source.task_id||session?.human||session?.state?.task_id!==source.task_id||session.state.bound_order||session.state.order_context||session.state.order_notice||session.state.confirmation?.purchase_confirmed||latest?.id!==eventId
      ||!current.conversation_observation?.messages.some(m=>m.message_id===source.message_id&&m.sender==='human_or_other'&&m.type==='image'&&m.images?.length===1))throw Error('HUMAN_IMAGE_CONTEXT_CHANGED');
  }
  function checkHumanContinuation(scope,getState,eventId){
    const session=store.session(scope),current=getState(),s=session?.state,latest=store.db.prepare('SELECT id FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
    if(session?.human||!s||s.task_id!==current.task_id||latest?.id!==eventId||s.bound_order||s.order_context||s.order_notice||s.order_lookup||s.after_sale_context||s.confirmation?.purchase_confirmed||(s.operations||[]).some(o=>['pending','running','unknown'].includes(o.status)))throw Error('HUMAN_CONTEXT_CHANGED');
  }
  function mappingCinema(identity,reference,state){
    const scope=checkIdentity(identity),saved=store.getReference(scope,reference);if(!agentInquiry(state))assertCityReference(state,saved);
    const fail=code=>Object.assign(Error(code),{code});
    if(saved.kind!=='cinemas')throw fail('MAPPING_CINEMA_REFERENCE_REQUIRED');
    const row=saved.row;
    if(!agentInquiry(state)&&cityCorrectionEpoch(state)&&String(row?.cityCode)!==state.buyer_city_correction.city_code)throw fail('CITY_CORRECTION_CINEMA_MISMATCH');
    if(!row||!['string','number'].includes(typeof row.cinemaId)||!/^\d{1,20}$/.test(String(row.cinemaId)))throw fail('MAPPING_CINEMA_ID_MISSING');
    // Actual LiangPiao cinema/list rows carry cityCode (for example 441900),
    // the same supplier city identity used by recognition.final_results.cityCode.
    if(!['string','number'].includes(typeof row.cityCode)||!/^\d{1,20}$/.test(String(row.cityCode)))throw fail('MAPPING_CITY_ID_MISSING');
    const cityRef=store.db.prepare("SELECT body FROM references_store WHERE scope=? AND kind='cities' AND (json_extract(body,'$.row.code')=? OR json_extract(body,'$.row.cityCode')=?) ORDER BY created DESC LIMIT 1").get(scope,String(row.cityCode),String(row.cityCode));
    const cityRow=cityRef?JSON.parse(cityRef.body).row:null;
    return {id:row.cinemaId,cinema_id:row.cinemaId,name:row.cinemaName||row.name||'',city:row.cityName||row.city_name||cityRow?.name||cityRow?.cityName||'',source_city_id:String(row.cityCode)};
  }
  const officialOrderReads=new WeakMap();
  function paymentReadCooling(identity){
    if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='payment_state_read_budget'").get())return false;
    return !!store.db.prepare('SELECT 1 FROM payment_state_read_budget WHERE shop=? AND cooldown_until>?').get(JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id]),Date.now());
  }
  function markPaymentReadCooldown(identity){
    const key=JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id]),now=Date.now();
    store.db.prepare('INSERT INTO payment_state_read_budget VALUES(?,?,?) ON CONFLICT(shop) DO UPDATE SET cooldown_until=CASE WHEN cooldown_until>? THEN cooldown_until ELSE excluded.cooldown_until END').run(key,now,now+60000,now);
  }
  function paymentConversationBusy(scope){return !!store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running','payment_waiting') LIMIT 1").get(scope);}
  async function attachRecordCosts(rows,identity){
    const orders=Array.isArray(rows?.orders)?rows.orders:[],quotes=Array.isArray(rows?.quotes)?rows.quotes:[];
    if(!orders.length)return rows;
    const yuan=cents=>Math.round(cents)/100;
    try{
      const bound=new Map();
      for(const r of store.db.prepare('SELECT order_id,wanda_id FROM issuance_bindings WHERE wanda_id IS NOT NULL').all())bound.set(String(r.order_id),String(r.wanda_id));
      const pending=[];
      for(const o of orders){if(o?.cost&&Number.isInteger(o.cost.cost_cents))continue;const w=bound.get(String(o?.order_id||''));if(w)pending.push([o,w]);}
      if(!pending.length)return rows;
      // 成本查询只是补数据，不能拖慢记录页：最多等 3 秒，超时就先返回空成本，下次打开再补。
      const {costs}=await gatewayFactory().lookupOrderCosts(identity.tenant_id,[...new Set(pending.map(x=>x[1]))],AbortSignal.timeout(3000));
      for(const [o,w] of pending){
        const c=costs.get(w);if(!c||!Number.isInteger(c.cost_cents))continue;
        o.cost={mode:'auto',cost_cents:c.cost_cents,paid_cents:c.paid_cents,payment_method:c.payment_method,card_rate_ppm:c.card_rate_ppm,estimated:c.estimated===true,source:c.source};
        o.cost_yuan=yuan(c.cost_cents);
        if(Number.isFinite(o.paid_yuan))o.margin_yuan=Math.round((o.paid_yuan-yuan(c.cost_cents))*100)/100;
      }
      const byQuote=new Map();
      for(const o of orders)if(o?.quote_id&&o?.cost&&Number.isInteger(o.cost.cost_cents))byQuote.set(String(o.quote_id),o);
      for(const q of quotes){
        const o=byQuote.get(String(q?.quote_id||''));if(!o)continue;
        const cents=o.cost.cost_cents,n=Number(q.ticket_count)||1;
        q.total_cost_yuan=Math.round(cents)/100;q.unit_cost_yuan=Math.round(cents/n)/100;
        if(Number.isFinite(q.total_sell_yuan))q.margin_total_yuan=Math.round((q.total_sell_yuan-q.total_cost_yuan)*100)/100;
      }
    }catch{return rows;}
    return rows;
  }
  async function readOrder(identity,id,{record=true,signal,chatObservation=false,auditOnly=false,beforeRecord=()=>{}}={}){
    if(['pinduoduo','taobao'].includes(identity.platform)){
      try{const f=await (identity.platform==='pinduoduo'?channelOrders:taobao).read(identity,id);return restrictObservedOrder(store,identity,terminalFacts(store,identity,f));}
      catch(error){const m=id&&manualOrders.get(identity,id);if(!m)throw error;return m;}
    }
    if(identity.platform!=='xianyu')return {status:'unsupported',summary:'当前平台暂未接入订单查询和改价，请店家处理订单'};
    if(!id){const refs=await business(identity,'related_orders',{});return {status:refs.length?'references':'not_linked',order_ids:refs};}
    if(!/^\d{1,64}$/.test(id))throw Error('INVALID_ORDER_ID');
    if(paymentReadCooling(identity)){const error=Error('INTERNAL_HTTP_429');error.code='INTERNAL_HTTP_429';throw error;}
    let r,identityAttempts=0;
    for(;;){
      try{r=await readWithRecovery(()=>internalCall(plugin,'/internal/orders/read',{tenant_id:identity.tenant_id,account_unb:identity.shop_id,buyer_id:identity.buyer_id,order_id:id},secret,chatObservation?2500:15000),signal,{retries:chatObservation?0:3,delay:2500});}
      catch(error){if(paymentReadRateLimited(error))markPaymentReadCooldown(identity);throw error;}
      const mismatch=String(r.orderId)!==id||String(r.accountUnb)!==identity.shop_id||String(r.buyerId)!==identity.buyer_id||String(r.tenantId)!==identity.tenant_id||r.buyerVerified!==true;
      if(!mismatch)break;
      // 买家刚拍下时插件可能还没完成买家核验，短暂重试再判定，避免一次抖动就把整轮回复打成“暂未查到结果”。
      if(++identityAttempts>=3)throw Error('ORDER_IDENTITY_UNVERIFIED');
      await delay(1500,undefined,{signal});
    }
    if(!Number.isInteger(r.orderStatus)||!/^\d{1,12}$/.test(String(r.payment)))throw Error('INVALID_ORDER_FACTS');
     beforeRecord();
    const facts={order_id:id,identity,buyer_verified:true,status:r.orderStatus,status_text:typeof r.orderStatusText==='string'?r.orderStatusText:null,amount_cents:Number(r.payment),amount_yuan:Math.round(Number(r.payment))/100,unpaid:r.orderStatus===1&&!r.payTime&&r.grouponPending===false,paid:[2,3,4].includes(r.orderStatus)&&Number.isFinite(Date.parse(r.payTime))&&r.grouponPending===false,paid_at:r.payTime,created_at:r.createdTime,observed_at:Number.isFinite(Date.parse(r.observedAt))?r.observedAt:new Date().toISOString()};
    facts.after_sale_pending=afterSaleHeld(store,scopeKey(identity),id);
    if(auditOnly)return facts;
    if([5,6].includes(facts.status))recordTerminal(store,identity,id,{status:facts.status,event_id:'read:'+id+':'+facts.status,source:'verified_order_read',observed_at:facts.observed_at});
    recordManualOfficial(identity,{raw:r,observed_at:r.observedAt});
    const current=restrictObservedOrder(store,identity,terminalFacts(store,identity,facts)),mirror=manualOrders.get(identity,id);
    if(mirror&&!store.db.prepare('SELECT 1 FROM order_facts WHERE scope=? AND order_id=?').get(scopeKey(identity),id)){
      const next={...current,observation_only:true,transactions_authorized:false,fulfillment_authorized:false,payment_policy_verified:false};manualOrders.observe(next);const returned=manualOrders.get(identity,id);if(returned)officialOrderReads.set(returned,current);return returned;
    }
    officialOrderReads.set(current,current);
    if(record)store.observeOrder(scopeKey(identity),current);return current;
  }
  async function readPddPriceFacts(identity,orderId){
    if(!orderId)return null;
    const facts=await readOrder(identity,orderId,{record:false}).catch(()=>null);
    if(!facts)return null;
    const current=terminalFacts(store,identity,facts);
    return afterSaleHeld(store,scopeKey(identity),orderId)?{...current,after_sale_pending:true}:current;
  }
  function reconcileTerms(scope,identity,state,eventId){
    const result=reconcileOwnTerms(store,scope,identity,state),native=annotateOwnRepriceState(store,scope,identity,state);
    if(result.changed||native.changed){rememberHumanTerms(state,identity);store.save(scope,state);store.trace(scope,eventId,{type:native.changed?'own_reprice_state_reconciled':'own_terms_receipt_reconciled',cleared:[...result.cleared,...native.cleared],retagged:result.retagged});}
    return result;
  }
  async function observeChat(identity,message,state,cfg,event){
    if(['pinduoduo','taobao'].includes(identity.platform)){
      try{
        const context=partialConversation(message.conversation,identity);
        if(!context||context.complete!==false||!Array.isArray(context.rows)||context.rows.length>50)throw Error('PARTIAL_HISTORY_INVALID');
        const now=Date.now();
        if(context.rows.some(r=>!r||![1,2].includes(r.messageType)||typeof r.content!=='string'||r.content.length>2000||typeof r.messageId!=='string'||r.messageId.length>200||r.sentAtMs<now-86400000))throw Error('PARTIAL_HISTORY_INVALID');
        const ownIds=store.db.prepare("SELECT json_extract(receipt,'$.message_id') id FROM commands WHERE scope=? AND status='succeeded' AND receipt IS NOT NULL").all(event.scope).map(r=>r.id).filter(Boolean);
        state.conversation_observation={...observeConversation(context.rows,{identity,taskId:state.task_id,since:now-86400000,now,ownIds,limit:cfg.memory?.messages,orderId:activeConversationOrderId(state,identity,message)}),complete:false,source:context.source};
        store.trace(event.scope,event.id,{type:'conversation_observed',source:context.source,messages:state.conversation_observation.messages.length});
      }catch{
        state.conversation_observation={status:'unavailable',task_id:state.task_id,captured_at:new Date().toISOString(),complete:false,messages:[],transactions_authorized:false};
      }
      store.save(event.scope,state);return;
    }
    if(identity.platform!=='xianyu')return;
    const historyStarted=Date.now();
    const historyRead=internalCall(plugin,'/internal/messages/read',{tenant_id:identity.tenant_id,shop_id:identity.shop_id,buyer_id:identity.buyer_id,chat_id:identity.chat_id},secret,4000).then(value=>({value}),error=>({error}));
    const boundId=state.bound_order?.order_id;
    const currentOffer=(state.offers||[]).some(o=>o.task_id===state.task_id&&o.bound_order_id===boundId);
    const confirmedOffer=(state.offers||[]).some(o=>o.task_id===state.task_id&&o.offer_id===state.confirmation?.offer_id&&state.confirmation?.bound_order_id===boundId);
    if(!state.order_context&&boundId&&(currentOffer||confirmedOffer)&&(!message.order_id||message.order_id===boundId))state.delivery_order_context={task_id:state.task_id,order_id:boundId};
    const orderId=activeConversationOrderId(state,identity,message);
    if(orderId){
      const source={kind:'platform_order_message',message_id:message.id,received_at:message.received_at??event.created};
      try{
        const facts=await timedStage(event.scope,event.id,'chat_order_read','official_order',()=>readOrder(identity,orderId,{chatObservation:true}));
        Object.assign(state,store.session(event.scope)?.state||{});
        mergeOrderObservation(state,identity,facts);
        if(message.order_id)selectOrderObservation(state,identity,facts,source);
        else if(state.order_lookup?.order_id===orderId)selectOrderObservation(state,identity,facts,state.order_lookup.source);
        if(state.bound_order?.order_id===facts.order_id)state.bound_order={...state.bound_order,...facts};
        if(state.order_context?.order_id===facts.order_id)state.delivery_order_context={task_id:state.task_id,order_id:facts.order_id,observation_only:true,identity};
        store.trace(event.scope,event.id,{type:'conversation_order_observed',order_id:facts.order_id,platform_status:facts.status,observation_only:true});
        if(facts.status===1)requestPaymentStateRefresh(identity,event);
      }catch(error){
        if(message.order_id)rememberOrderLookupFailure(state,identity,orderId,source,{code:error.code||'ORDER_REFRESH_FAILED',...safeDiagnostic(error)});
        store.trace(event.scope,event.id,{type:'conversation_order_refresh_unavailable',order_id:orderId,code:error.code||'ORDER_REFRESH_FAILED',diagnostic:safeDiagnostic(error)});
        requestPaymentStateRefresh(identity,event,error);
      }
    }
    const now=Date.now(),hours=cfg.memory?.hours>=1&&cfg.memory?.hours<=24?cfg.memory.hours:24;
    const operatorSource=message.origin==='operator_requote'?store.db.prepare('SELECT created FROM events WHERE id=? AND scope=?').get(message.operator_requote.source_event_id,event.scope):null;
    const since=operatorSource?Math.max(now-hours*3600000,operatorSource.created-2000):now-hours*3600000;
    try{
      const history=await historyRead;
      store.trace(event.scope,event.id,{type:'stage_timing',stage:'chat_history_read',status:history.error?'failed':'success',duration_ms:Date.now()-historyStarted});
      if(history.error)throw history.error;const rows=history.value;
      const ownIds=store.db.prepare("SELECT json_extract(receipt,'$.message_id') id FROM commands WHERE scope=? AND status='succeeded' AND receipt IS NOT NULL").all(event.scope).map(r=>r.id).filter(Boolean);
      state.conversation_observation=observeConversation(rows,{identity,taskId:state.task_id,since,now:Date.now(),ownIds,limit:cfg.memory?.messages,orderId});
      store.trace(event.scope,event.id,{type:'conversation_observed',messages:state.conversation_observation.messages.length});
    }catch(error){
      state.conversation_observation={status:'unavailable',task_id:state.task_id,captured_at:new Date().toISOString(),messages:[],transactions_authorized:false};
      store.trace(event.scope,event.id,{type:'conversation_history_unavailable',diagnostic:safeDiagnostic(error,{path:'/internal/messages/read'})});
    }
    if(observeCloseCard(store,identity,state,message))Object.assign(state,store.session(event.scope).state);
    store.save(event.scope,state);
  }
  async function refreshPresentationHistory(identity,event,offerId){
    if(['taobao','pinduoduo'].includes(identity.platform)){
      const state=store.session(event.scope).state,source=JSON.parse(event.body).message;
      await observeChat(identity,source,state,await business(identity,'config',{}),event);return;
    }
    if(identity.platform!=='xianyu')throw Error('PRESENTATION_FULL_HISTORY_REQUIRED');
    const rows=await internalCall(plugin,'/internal/messages/read',{tenant_id:identity.tenant_id,shop_id:identity.shop_id,buyer_id:identity.buyer_id,chat_id:identity.chat_id},secret,4000);
    if(!Array.isArray(rows)||rows.length>=100)throw Error('PRESENTATION_FULL_HISTORY_REQUIRED');
    const state=store.session(event.scope).state;
    const sourceId=JSON.parse(event.body).message.id,sourceRows=rows.filter(r=>r.messageId===sourceId&&r.direction==='inbound');
    if(sourceRows.length!==1)throw Error('PRESENTATION_HISTORY_UNVERIFIED');
    const offer=state.offers?.find(o=>o.offer_id===offerId),start=Math.min(Date.parse(offer?.created_at),event.created,sourceRows[0].sentAtMs)-2000;
    if(!Number.isFinite(start))throw Error('PRESENTATION_OFFER_CHANGED');
    const ownIds=store.db.prepare("SELECT json_extract(receipt,'$.message_id') id FROM commands WHERE scope=? AND status='succeeded' AND receipt IS NOT NULL").all(event.scope).map(r=>r.id).filter(Boolean);
    state.conversation_observation=observeConversation(rows.filter(r=>r.sentAtMs>=start),{identity,taskId:state.task_id,since:0,now:Date.now(),ownIds,limit:100});
    store.save(event.scope,state);
  }
  function quoteContract(identity,quote){
    if(!quote.supplier_contract_reference)return null;
    const saved=store.getReference(checkIdentity(identity),quote.supplier_contract_reference);
    if(saved.kind!=='liangpiao_supplier_contract'||scopeKey(saved.identity)!==scopeKey(identity))throw Error('SECOND_QUOTE_CONTRACT_UNVERIFIED');
    return saved;
  }
  async function readRefund(identity,refundId){
    if(identity.platform!=='xianyu'||!/^\d{1,64}$/.test(refundId))throw Error('INVALID_REFUND_SCOPE');
    const scope=scopeKey(identity),job=store.db.prepare('SELECT order_id FROM order_resolution_jobs WHERE scope=? AND refund_order_id=?').get(scope,refundId);
    if(!job)throw Error('REFUND_SOURCE_REQUIRED');
    return internalCall(plugin,'/internal/refunds/read',{tenant_id:identity.tenant_id,account_unb:identity.shop_id,buyer_id:identity.buyer_id,order_id:job.order_id,refund_order_id:refundId},secret);
  }
  function discountedContract(identity,quote,base,discount){
    if(base){
      const contract=structuredClone(base);delete contract.kind;
      contract.total_sell_cents=quote.total_price_cents;
      if(Number.isSafeInteger(contract.max_price_cents)){
        contract.max_price_cents-=discount;
        if(contract.max_price_cents<=0||contract.max_price_cents<quoteCostFloor(quote,base))throw Error('SECOND_QUOTE_BUDGET_INSUFFICIENT');
      }
      quote.supplier_contract_reference=store.reference(checkIdentity(identity),'liangpiao_supplier_contract',contract);
    }
    return quote;
  }
  function verifyOfferQuote(identity,fresh,offer,option){
    if(humanTermsBoundary(store.session(scopeKey(identity))?.state,identity))throw Error('MANUAL_TERMS_PRIORITY');
    if(!offer.second_quote)return reapplyChannelSettlement(store,identity,fresh,offer,option);
    const saved=store.db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(checkIdentity(identity),offer.second_quote.parent_offer_id),parent=saved?JSON.parse(saved.body):null;
    const parentOption=parent?.options?.find(o=>o.label===option.label);
    if(parentOption)fresh=clearChannelSettlementForConcession(store,identity,reapplyChannelSettlement(store,identity,fresh,parent,parentOption));
    const expected=option.channel_settlement?{...option,total_price_cents:option.channel_settlement.base_target_total_fen}:option;
    const contract=quoteContract(identity,fresh),next=reapplySecondQuote(fresh,offer,expected,quoteCostFloor(fresh,contract),parent);
    return reapplyChannelSettlement(store,identity,discountedContract(identity,next,contract,offer.second_quote.discount_cents),offer,option);
  }
  async function prepareSecondQuote(identity,spec,cfg){
    const scope=checkIdentity(identity),state=structuredClone(store.session(scope).state),parent=state.offers.find(o=>o.offer_id===spec.offer_id);
    if(parent?.options.length!==1||parent.second_quote||quoteRestriction({...state,source:{provider:parent.provider},verified_show:parent.show},cfg)||wandaRouteRestriction(parent.provider,parent.show?.cinema_name))return null;
    const original=parent.options[0],inquiry={...state,request:{...state.request,quantity:original.quantity,selected_seats:original.names,relative_direction:'',position_note:''}};let fresh;
    if(parent.provider==='wanda'){
      const snapshot=await gatewayFactory().read('/api/showtime/seats',{showtimeId:parent.showtime_id});if(snapshot.evidence.stale)return null;
      const areas=normalizeSeats(snapshot.data);inquiry.seat_result={...state.seat_result,status:'verified',showtime:{...state.verified_show,cinema_id:state.mapping?.wanda_cinema_id,showtime_id:parent.showtime_id},all_seats:areas.flatMap(a=>a.seats.map(s=>({...s,area_code:a.area_code,official_price_cents:a.official_price_cents,member_price_cents:a.member_price_cents,member_price_mode:a.member_price_mode}))),evidence:[snapshot.evidence]};retainWandaPrices(inquiry);fresh=await priceWandaQuote(business,identity,makeWandaQuote(inquiry),inquiry,original.quote);
    }else if(parent.provider==='liangpiao')fresh=(await liangpiao(identity,{action:'quote',reference:parent.provider_reference},inquiry,cfg)).quote;
    if(fresh?.status==='quoted')fresh=clearChannelSettlementForConcession(store,identity,reapplyChannelSettlement(store,identity,fresh,parent,original));
    if(fresh?.status!=='quoted'||fresh.total_price_cents!==original.total_price_cents||JSON.stringify(fresh.selected_seats.map(s=>s.seat_id).sort())!==JSON.stringify([...original.seat_ids].sort()))return null;
    const contract=quoteContract(identity,fresh),discounted=discountedQuote(fresh,quoteCostFloor(fresh,contract),spec.policy.discount_percent);if(!discounted)return null;
    const quote=discountedContract(identity,discounted.quote,contract,discounted.discount_cents);
    const option={...structuredClone(original),quote,total_price_cents:quote.total_price_cents,unit_price_cents:quote.unit_price_cents};
    delete option.channel_settlement;
    const offer={...structuredClone(parent),offer_id:crypto.randomUUID(),status:'draft',created_at:new Date().toISOString(),delivered_at:undefined,expires_at:quote.expires_at||parent.expires_at,options:[option],reminder_policy:reminderPolicy(cfg),second_quote:{parent_offer_id:parent.offer_id,original_total_cents:original.total_price_cents,discount_percent:spec.policy.discount_percent,discount_cents:discounted.discount_cents}};
    finalizeChannelOffer(store,identity,offer,cfg);
    if(offer.options[0].total_price_cents>=original.total_price_cents)return null;
    offer.status='queued';
    state.offers.push(offer);state.offers=state.offers.slice(-16);state.quote=offer.options[0].quote;state.confirmation=null;
    return {state,offer,text:secondOfferText(offer,cfg)};
  }
  const ownership=createOrderOwnership({store,readOrder,onObserved:async(...args)=>{await intercept.observeRefund(...args);await resolution.observe(...args);}});
  const reminders=createReminders({store,business,readOrder,prepareSecondQuote});
  const shipping=createShipping({store,readOrder,business});
  const greetings=createGreetings({store});
  const guide=createTicketGuide({store,business,readOrder,deliveryEnabled:()=>env.AGENT_ISSUANCE_DELIVERY_ENABLED==='true'});
  const offshelf=createOffshelfReply({store,business,readProduct:async(identity,itemId)=>{
    const value=await internalCall(plugin,'/internal/operations/read',{tenant_id:identity.tenant_id,shop_id:identity.shop_id,operation:'product',item_id:itemId},secret);
    return {itemId:value?.itemId,accountUnb:value?.accountUnb,itemStatus:value?.itemStatus};
  }});
  const fulfillment=createLiangpiaoFulfillment({store,business,readOrder,
    deliveryEnabled:()=>env.AGENT_ISSUANCE_DELIVERY_ENABLED==='true'});
  const taobao=createTaobaoCommerce({store,business,manualOrders,observeOfficialPayment:recordManualOfficial,ticketEvidence:(identity,orderId)=>taobaoPickupDelivery(store,identity,orderId),
    onPaid:(identity,evidenceId,_body,cfg)=>{
      if(typeof fulfillment.queueTaobao!=='function')throw Error('TAOBAO_LP_CONTRACT_NOT_READY');
      return fulfillment.queueTaobao(identity,evidenceId,cfg);
    }});
  const taobaoPaymentNotice=createTaobaoPaymentNotice({store,business,readOrder:(...args)=>taobao.read(...args)});
  const purchasePaidNotices=createPurchasePaidNotices({store,business,readOrder,withScope:async(scope,fn)=>{if(busy||activeScopes.has(scope)||activeScopes.size>=3||store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running','payment_waiting') LIMIT 1").get(scope))return false;activeScopes.add(scope);try{return await fn();}finally{activeScopes.delete(scope);}}});
  const paymentStateRefresh=createPaymentStateRefresh({store,
    readOrder:(identity,orderId)=>readOrder(identity,orderId,{record:false,chatObservation:true}),
    recordFacts:(scope,facts)=>store.observeOrder(scope,facts),
    canRun:async identity=>{const scope=checkIdentity(identity),session=store.session(scope);if(busy||!session||session.human||paymentConversationBusy(scope))return false;const cfg=await business(identity,'config',{});return !store.session(scope)?.human&&!paymentConversationBusy(scope)&&receptionAllowed(identity,cfg);},
    withScope:async(scope,fn)=>{if(busy||activeScopes.has(scope)||activeScopes.size>=3||paymentConversationBusy(scope))return false;activeScopes.add(scope);try{return await fn();}finally{activeScopes.delete(scope);}},
    onPaid:({identity,order_id,event_id})=>handle('/internal/agent/payment-events',{tenant_id:identity.tenant_id,shop_id:identity.shop_id,order_id,event_id})});
  function requestPaymentStateRefresh(identity,event,initialError){
    const queued=paymentStateRefresh.request({identity,source_event_id:event.id,initialError});
    if(queued.accepted)store.trace(event.scope,event.id,{type:'payment_state_refresh_requested',request_id:queued.id,order_id:JSON.parse(store.db.prepare('SELECT body FROM events WHERE id=?').get(event.id).body).message.order_id,duplicate:queued.duplicate===true,coalesced:queued.coalesced===true});
    return queued.accepted;
  }
  const taobaoTicketLookup=createTaobaoTicketLookup({store,business,readOrder:(...args)=>taobao.read(...args)});
  const intercept=createOrderIntercept({store,business,readOrder});
  const resolution=createOrderResolution({store,business,readOrder,readRefund,readVirtualOrder:(identity,orderId)=>manualOrders.get(identity,orderId),deliveryEnabled:()=>env.AGENT_ISSUANCE_DELIVERY_ENABLED==='true'});
  const virtualShipment=createVirtualShipment({store,manualOrders,resolution,business,env});
  const humanPause=createHumanPause({store,business});
  const quoteSendHistory=createQuoteSendHistory({store,read:identity=>internalCall(plugin,'/internal/messages/read',{tenant_id:identity.tenant_id,shop_id:identity.shop_id,buyer_id:identity.buyer_id,chat_id:identity.chat_id},secret,4000)});
  const issuance=createIssuanceHandoff({store,channelSettings:identity=>business(identity,'config',{}),refreshOrder:readOrder,
    deliveryEnabled:()=>env.AGENT_ISSUANCE_DELIVERY_ENABLED==='true',
    notificationSettings:async identity=>reminderPolicy(await business(identity,'config',{})),
    shippingEnabled:async identity=>(await business(identity,'config',{})).features?.order_ship?.auto_ship===true,
    guideSettings:async identity=>(await business(identity,'config',{})).ticket_guide||null,
    onDeduction:(identity,args)=>business(identity,'issuance_deduction',args)});
  async function currentStageOrder(identity,orderId){
    if(!orderId)return null;
    const row=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(checkIdentity(identity),orderId);
    const fact=row?JSON.parse(row.body):null,age=Date.now()-Date.parse(fact?.observed_at);
    if(fact?.buyer_verified===true&&fact.identity&&checkIdentity(fact.identity)===checkIdentity(identity)&&age>=0&&age<10000)return fact;
    return readOrder(identity,orderId);
  }
  async function syncOne(){
    if(syncBusy)return false;syncBusy=true;let pending;
    try{
      pending=store.ledgerPending();
      const identity=pending?JSON.parse(store.db.prepare('SELECT identity FROM sessions WHERE scope=?').get(pending.scope).identity):null;if(identity)checkIdentity(identity);
      if(pending){
        const missing=store.db.prepare("SELECT DISTINCT json_extract(body,'$.order_id') order_id FROM commands WHERE scope=? AND type IN ('reprice','ship') AND status IN ('succeeded','unknown','running')").all(pending.scope).filter(row=>!store.db.prepare('SELECT 1 FROM order_facts WHERE scope=? AND order_id=?').get(pending.scope,row.order_id)||store.db.prepare('SELECT 1 FROM order_refresh WHERE scope=? AND order_id=?').get(pending.scope,row.order_id));
        for(const row of missing){
          const created=store.db.prepare("SELECT max(created) at FROM commands WHERE scope=? AND json_extract(body,'$.order_id')=? AND type IN ('reprice','ship') AND status IN ('succeeded','unknown','running')").get(pending.scope,row.order_id).at||0;
          store.db.prepare('INSERT INTO ledger_order_reads(scope,order_id,source_created) VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET source_created=excluded.source_created,next_attempt=0,failures=0 WHERE excluded.source_created>ledger_order_reads.source_created').run(pending.scope,row.order_id,created);
        }
      }
      const snapshot=pending?store.ledgerSnapshot(pending.scope):null;
      return await localLedgerTick({publish:async()=>{
        if(!pending)return false;
        const result=await business(identity,'sync_ledger',{snapshot});
        if(result?.synced!==true||result.version!==snapshot.version)throw Error('LEDGER_SYNC_UNVERIFIED');
        store.ledgerDone(pending.scope,snapshot.version);return true;
      },refresh:async()=>{
        if(await paymentStateRefresh.tick())return true;
        const jobs=store.db.prepare('SELECT * FROM ledger_order_reads WHERE failures<4 AND next_attempt<=? ORDER BY next_attempt,scope,order_id LIMIT 100').all(Date.now());
        for(const row of jobs){
          const identityRow=store.db.prepare('SELECT identity FROM sessions WHERE scope=?').get(row.scope),refreshIdentity=identityRow?JSON.parse(identityRow.identity):null;if(!refreshIdentity){store.db.prepare('DELETE FROM ledger_order_reads WHERE scope=? AND order_id=?').run(row.scope,row.order_id);continue;}checkIdentity(refreshIdentity);
          const deferred=paymentReadCooling(refreshIdentity)||store.db.prepare("SELECT 1 FROM payment_state_refresh p WHERE p.scope=? AND p.order_id=? AND p.status IN ('pending','ready','exhausted','held_review') AND p.created>=coalesce((SELECT max(c.created) FROM commands c WHERE c.scope=p.scope AND json_extract(c.body,'$.order_id')=p.order_id AND c.type IN ('reprice','payment_contract','ship') AND c.status IN ('pending','running','unknown','succeeded')),0)").get(row.scope,row.order_id);
          if(deferred){store.db.prepare('UPDATE ledger_order_reads SET next_attempt=? WHERE scope=? AND order_id=?').run(Date.now()+5000,row.scope,row.order_id);continue;}
          try{await readOrder(refreshIdentity,row.order_id);store.db.prepare('DELETE FROM ledger_order_reads WHERE scope=? AND order_id=?').run(row.scope,row.order_id);}
          catch{const failures=Math.min(row.failures+1,8);store.db.prepare('UPDATE ledger_order_reads SET next_attempt=?,failures=? WHERE scope=? AND order_id=?').run(Date.now()+Math.min(300000,5000*2**(failures-1)),failures,row.scope,row.order_id);}
          break; // At most one background order lookup per tick.
        }
        return false;
      }});
    }catch{if(pending)store.ledgerFailed(pending.scope);return false;}finally{syncBusy=false;}
  }
  async function liangpiao(identity,args,state,turnConfig){
    const scope=scopeKey(identity),allowed=['cities','cinemas','movies','shows','seats','quote'];if(!allowed.includes(args.action))throw Error('LIANGPIAO_ACTION_NOT_ALLOWED');
    const ref=args.reference?store.getReference(scope,args.reference):null;
    if(args.reference&&!agentInquiry(state))assertCityReference(state,ref);
    if(!agentInquiry(state)&&cityCorrectionEpoch(state)&&args.action==='cinemas'&&(!state.buyer_city_correction.city_code||String(args.city_code)!==state.buyer_city_correction.city_code))throw Error('CITY_CORRECTION_DIRECTORY_REQUIRED');
    if(args.action==='quote'){
      const route=wandaRouteRestriction('liangpiao',ref?.cinema_name||ref?.row?.cinemaName);
      if(route)return route;
      if(state.request.quantity>4||(args.selected_seats||state.request.selected_seats||[]).length>4)return {status:'needs_clarification',code:'LIANGPIAO_SEAT_LIMIT',max_seats_per_order:4,requested_quantity:state.request.quantity,summary:'单笔最多四张；保留完整需求，先沟通分单安排，不自动截断或编造座位'};
    }
    let input={keyword:args.keyword,city_code:args.city_code,date:args.date||state.request.date,page:args.page||1};
    if(input.page<1||input.page>5)throw Error('LIANGPIAO_QUERY_PAGE_LIMIT');
    if(args.action==='shows'){
      if(ref?.kind!=='cinemas')throw Error('CINEMA_REFERENCE_REQUIRED');input.cinema_id=ref.row.cinemaId||ref.row.id;
    }
    if(['seats','quote'].includes(args.action)){
      if(ref?.kind!=='shows')throw Error('SHOW_REFERENCE_REQUIRED');input.show_id=ref.row.showId||ref.row.id;
    }
    let actualShow;
    if(args.action==='quote'){
      const r=ref.row;const movie=r.movieName||((await business(identity,'movie_detail',{movie_id:r.movieId})).movieName);
      const starts=new Date(r.startTime);if(!Number.isFinite(starts.getTime())||starts.getTime()<=Date.now())throw Error('LIANGPIAO_SHOW_EXPIRED');
      actualShow={...r,cinema_id:ref.cinema_id,cinema_name:ref.cinema_name||r.cinemaName||'',film_name:movie,hall_name:r.hallName,start_time_ms:starts.getTime()};
      const cfg=turnConfig||await business(identity,'config',{}),restriction=quoteRestriction({...state,source:{provider:'liangpiao'},verified_show:actualShow},cfg);
      if(restriction)return {status:'unavailable',...restriction};
      input={recognition:{cinema_id:ref.cinema_id,movie_id:r.movieId,show_id:String(input.show_id),cinema_name:ref.cinema_name||r.cinemaName||'',movie_name:movie,hall_name:r.hallName||'',start_time:r.startTime,expected_seat_count:state.request.quantity,match_level:'EXACT'},selected_names:state.request.selected_seats};
    }
    const value=await inquiryRead(state,args.action,input,()=>business(identity,args.action,input),{config:turnConfig||{}});
    if(args.action==='quote'){
      const evidence_reference=store.reference(scope,'quote_evidence',value);
      if(value.status!=='quoted'||value.sale_price_final!==true||!Number.isSafeInteger(value.total_price_cents)||value.total_price_cents<=0)return {status:'unavailable',summary:'良票业务未返回经过本店规则计算的有效售价',reason:/^(LIANGPIAO_RULE_MODE_CHANGED_REQUERY|SUPPLIER_UNAVAILABLE|SUPPLIER_FIXED_UNAVAILABLE)$/.test(value.reason||'')?value.reason:'ORIGINAL_QUOTE_REJECTED',evidence_reference};
      const seats=value.selected_seats,requested=input.selected_names;
      if(!Number.isInteger(value.quantity)||value.quantity<1||value.quantity>4||value.quantity!==state.request.quantity||!Array.isArray(seats)||seats.length!==value.quantity||!Array.isArray(requested)||requested.length!==value.quantity||new Set(requested).size!==value.quantity||seats.some(s=>!requested.includes(s.seatNo)||!Number.isInteger(s.rowNo)||s.rowNo<0||!Number.isInteger(s.colNo)||s.colNo<0)||new Set(seats.map(s=>s.seatNo)).size!==value.quantity||new Set(seats.map(s=>JSON.stringify([s.rowNo,s.colNo,String(s.areaId??'')]))).size!==value.quantity)return {status:'unavailable',reason:'LIANGPIAO_QUOTE_SEATS_UNVERIFIED',evidence_reference};
      const contract=value.supplier_contract;
      if(!contract||['platform','tenant_id','shop_id','buyer_id','chat_id'].some(k=>contract.identity?.[k]!==identity[k])||String(contract.cinema_id)!==String(ref.cinema_id)||String(contract.showtime_id)!==String(ref.row.showId||ref.row.id)||String(contract.movie_id)!==String(ref.row.movieId)||contract.quantity!==value.quantity||contract.total_sell_cents!==value.total_price_cents||contract.expires_at!==value.expires_at||!Array.isArray(contract.seats)||JSON.stringify(contract.seats.map(s=>[s.rowNo,s.colNo,String(s.areaId??'')]).sort())!==JSON.stringify(seats.map(s=>[s.rowNo,s.colNo,String(s.areaId??'')]).sort()))return {status:'unavailable',reason:'LIANGPIAO_CONTRACT_UNVERIFIED',evidence_reference};
      if(!Number.isFinite(Date.parse(value.expires_at))||Date.parse(value.expires_at)<=Date.now())return {status:'unavailable',reason:'LIANGPIAO_QUOTE_EXPIRED',summary:'良票返回的价格已过有效期，请重新查询',evidence_reference};
      const supplier_contract_reference=store.reference(scope,'liangpiao_supplier_contract',contract);
      if(typeof value.verified_hall_name==='string'&&value.verified_hall_name)actualShow.hall_name=value.verified_hall_name;
      const quote={status:'quoted',sale_price_final:true,quantity:value.quantity,unit_price_cents:value.total_price_cents%value.quantity===0?value.total_price_cents/value.quantity:null,unit_price_basis:value.total_price_cents%value.quantity===0?'per_ticket':'total_allocation',total_price_cents:value.total_price_cents,expires_at:value.expires_at,source:'original_liangpiao_business',selected_seats:seats.map(s=>({seat_id:JSON.stringify([s.rowNo,s.colNo,String(s.areaId??'')]),name:s.seatNo})),showtime_id:String(ref.row.showId||ref.row.id),evidence_reference,supplier_contract_reference,supplier_cost_estimated:value.supplier_cost_estimated===true,pricing_rule_id:value.pricing_rule_id,pricing_rule_revision:value.pricing_rule_revision};
      return {quote,reference:args.reference,actual_show:actualShow,buyer_request:state.request};
    }
    if(args.action==='seats'){
      const recognized=state.recognition_superseded?null:state.recognition?.cinema;
      const member_inventory=recognized&&String(recognized.id)===String(ref.cinema_id)?await readMemberInventory(gatewayFactory(),recognized,ref.row,value.seats||[]):{status:'unverified'};
      return {status:'success',hall_name:value.hall_name,graph_reliable:value.graph_reliable,max_seats_per_order:Math.min(4,value.max_seats_per_order||4),areas:value.areas?.map(a=>({area_id:a.areaId})),seats:value.seats?.map(s=>({seatNo:s.seatNo,rowNo:s.rowNo,colNo:s.colNo,areaId:s.areaId,status:s.status,graphRow:s.graphRow,graphCol:s.graphCol,loveStatus:s.loveStatus})),show_reference:args.reference,show:ref.row,cinema_id:ref.cinema_id,cinema_name:ref.cinema_name,member_inventory};
    }
    const items=rows(value).map(row=>({reference:store.reference(scope,args.action,{city_correction_epoch:cityCorrectionEpoch(state),row,cinema_id:input.cinema_id,cinema_name:ref?.row?.cinemaName||ref?.row?.name||''}),...row}));
    return {status:'success',items,page:input.page,pagination_complete:Array.isArray(value)||items.length<200,raw:args.action==='seats'?value:undefined};
  }
  function operatorRequoteSafe(identity,sourceId,stateHash,taskId){
    const scope=checkIdentity(identity),session=store.db.prepare('SELECT * FROM sessions WHERE scope=?').get(scope);
    if(!session||session.human||JSON.stringify(JSON.parse(session.identity))!==JSON.stringify(identity)||!session.state||createHash('sha256').update(session.state).digest('hex')!==stateHash)throw Error('OPERATOR_REQUOTE_CONTEXT_CHANGED');
    const state=JSON.parse(session.state),source=store.db.prepare('SELECT * FROM events WHERE id=? AND scope=?').get(sourceId,scope);
    if(!source||source.status!=='completed'||source.body===null||state.task_id!==taskId)throw Error('OPERATOR_REQUOTE_SOURCE_INVALID');
    const original=JSON.parse(source.body);if(original.message.origin||JSON.stringify(original.identity)!==JSON.stringify(identity))throw Error('OPERATOR_REQUOTE_SOURCE_INVALID');
    const latest=store.db.prepare("SELECT id FROM events WHERE scope=? AND coalesce(json_extract(body,'$.message.origin'),'')!='operator_requote' ORDER BY rowid DESC LIMIT 1").get(scope);
    if(latest?.id!==sourceId||state.bound_order||state.order_context||state.order_lookup||state.order_notice||state.confirmation||state.price_probe||state.operations?.length||state.offers?.length||state.related_orders?.length||!Number.isInteger(state.request?.quantity)||state.request.quantity<1||state.request.selected_seats?.length!==state.request.quantity)throw Error('OPERATOR_REQUOTE_FINANCIAL_CONTEXT');
    for(const table of ['order_facts','order_links','order_refresh','lp_fulfillments','issuance_bindings'])if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)&&store.db.prepare('SELECT 1 FROM '+table+' WHERE scope=? LIMIT 1').get(scope))throw Error('OPERATOR_REQUOTE_FINANCIAL_CONTEXT');
    if(store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND (status IN ('pending','running','unknown') OR type IN ('reprice','ship','goods_card','image')) LIMIT 1").get(scope)||store.db.prepare("SELECT 1 FROM references_store WHERE scope=? AND kind LIKE '%contract%' LIMIT 1").get(scope))throw Error('OPERATOR_REQUOTE_UNRESOLVED');
    return {scope,state,source};
  }
  function operatorRequoteCurrent(identity,message){
    if(message.origin!=='operator_requote')return;
    const scope=checkIdentity(identity),session=store.session(scope),s=session?.state;
    const latest=store.db.prepare("SELECT id FROM events WHERE scope=? AND coalesce(json_extract(body,'$.message.origin'),'')!='operator_requote' ORDER BY rowid DESC LIMIT 1").get(scope);
    if(session?.human||latest?.id!==message.operator_requote.source_event_id||s?.task_id!==message.operator_requote.task_id||s.bound_order||s.order_context||s.order_lookup||s.order_notice||s.confirmation||s.operations?.length||s.related_orders?.length)throw Error('OPERATOR_REQUOTE_CONTEXT_CHANGED');
    for(const table of ['order_facts','order_links','order_refresh','lp_fulfillments','issuance_bindings'])if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)&&store.db.prepare('SELECT 1 FROM '+table+' WHERE scope=? LIMIT 1').get(scope))throw Error('OPERATOR_REQUOTE_FINANCIAL_CONTEXT');
  }
  async function refreshHumanOrders(){
    if(humanRefreshBusy)return;
    humanRefreshBusy=true;
    try{
      for(const hold of store.db.prepare('SELECT scope,started FROM human_holds').all()){
        if(activeScopes.has(hold.scope)||(humanRefreshAt.get(hold.scope)||0)>Date.now())continue;
        humanRefreshAt.set(hold.scope,Date.now()+15000);
        const held=store.session(hold.scope),orderId=held?.state?.bound_order?.order_id;
        if(!held?.human||!orderId)continue;
        try{
          const cfg=await business(held.identity,'config',{}),selected=cfg.manual?.close_on_status||[];
          if(!selected.length)continue;
          const stillHeld=()=>{
            const current=store.session(hold.scope);
            const latest=store.db.prepare('SELECT started FROM human_holds WHERE scope=?').get(hold.scope);
            return current?.human&&latest?.started===hold.started&&current.state?.bound_order?.order_id===orderId;
          };
          if(!stillHeld())continue;
          const facts=await readOrder(held.identity,orderId,{chatObservation:true,beforeRecord:()=>{
            if(!stillHeld())throw Error('HUMAN_HOLD_CHANGED');
          }});
          if(!stillHeld())continue;
          if(['已发货','已退款','交易关闭'].includes(facts.status_text)&&selected.includes(facts.status_text))store.handoff(hold.scope,false,{cutoff:Date.now()});
        }catch{/* Read failure leaves the human hold intact. */}
      }
    }finally{humanRefreshBusy=false;}
  }
  // The image turn owns this scope, so a new text message only gets one queue
  // command built from saved facts. It never opens a turn and never saves state,
  // and the original message stays pending for normal processing.
  function queueBusyAck(identity,message,eventId){
    const scope=scopeKey(identity),session=store.session(scope),state=session?.state;
    const unresolved=!!store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND status IN ('pending','running','unknown') AND type IN ('reprice','goods_card','image') LIMIT 1").get(scope);
    // Checkpoint 1: a receipt is only generated for a real long task, and only
    // when the message is still unanswered and no human answer is on record.
    const decision=queuedAckDecision({store,scope,eventId,message,busy:activeScopes.has(scope),session,state,unresolved,afterSale:!!state&&afterSaleActive(state),lastAt:queuedAckAt.get(scope)||0});
    if(!decision.command){if(decision.reason!=='not_applicable')store.trace(scope,eventId,{type:'queued_ack_suppressed',stage:'enqueue',reason:decision.reason});return null;}
    const command=decision.command;
    queuedAckAt.set(scope,Date.now());
    store.enqueue(scope,eventId,'text',{identity,...command},'queued-ack:'+eventId);
    store.trace(scope,eventId,{type:'queued_ack_sent',text:command.text,transactions_authorized:false});
    return command;
  }
  // The turn is running but the buyer has waited past LONG_TASK_MS with no reply
  // command yet. One receipt per throttle window, built from saved facts only.
  function delayedAckOne(now=Date.now()){
    const rows=store.db.prepare("SELECT id,scope,body FROM events WHERE status='running' AND (created<=? OR (created<=? AND (json_extract(body,'$.message.image_url') IS NOT NULL OR json_extract(body,'$.message.image') IS NOT NULL))) ORDER BY created LIMIT 4").all(now-LONG_TASK_MS,now-IMAGE_ACK_MS);
    let sent=false;
    for(const row of rows){
      let parsed;try{parsed=JSON.parse(row.body);}catch{continue;}
      const identity=parsed.identity,message=parsed.message;
      if(!identity||!message)continue;
      const scope=row.scope,session=store.session(scope),state=session?.state;
      const decision=delayedQueuedAckDecision({store,scope,eventId:row.id,afterSale:!!state&&afterSaleActive(state),lastAt:queuedAckAt.get(scope)||0,now});
      if(!decision.command)continue;
      queuedAckAt.set(scope,now);
      store.enqueue(scope,row.id,'text',{identity,...decision.command},'queued-ack:'+row.id);
      store.trace(scope,row.id,{type:'queued_ack_sent',stage:'delayed',text:decision.command.text,transactions_authorized:false});
      sent=true;
    }
    return sent;
  }
  async function processOne(){
    if(busy||activeScopes.size>=3)return false;busy=true;
    let claimedScope=null,recognitionRead;
    try{
      // Payment may arrive before the original SDK reprice receipt. Keep its
      // native event durable; only a terminal receipt can release the wait.
      store.db.prepare("UPDATE events SET status='pending' WHERE status='payment_waiting' AND EXISTS (SELECT 1 FROM commands c WHERE c.id=json_extract(events.body,'$.message.reprice_id') AND c.scope=events.scope AND c.type='reprice' AND c.status NOT IN ('pending','running'))").run();
      store.resumeExpired();
       void refreshHumanOrders().catch(()=>{});
      let event=claimReceptionEvent(store,waitingUntil,Date.now(),activeScopes);if(!event)return activeScopes.size?false:await reminders.tick();
      claimedScope=event.scope;activeScopes.add(claimedScope);busy=false;
       store.trace(event.scope,event.id,{type:'stage_timing',stage:'queue_to_claim',status:'success',duration_ms:Date.now()-event.created});
      let {identity,message}=event;const session=store.session(event.scope);message.received_at=event.created;
      if(event.created<=MANUAL_BACKLOG_CUTOFF&&!message.kind&&!message.order_id&&!message.origin){store.finish(event.id,'operator_skipped');return true;}
      let state=session.state||newCustomerState(event.scope,event.scope);
      if(identity.platform==='taobao'){if(!session.state)store.save(event.scope,state);attachLastChannelNotice(store,identity);state=store.session(event.scope).state;}
      if(message.origin==='operator_requote'){
        try{operatorRequoteSafe(identity,message.operator_requote.source_event_id,message.operator_requote.state_sha256,message.operator_requote.task_id);}
        catch(e){store.trace(event.scope,event.id,{type:'operator_requote_aborted',reason:e.message});store.finish(event.id,'failed',e.message);return true;}
      }
      try{
        if(message.kind==='verified_paid_selection'){
          try{
            if(message.origin!=='official_paid_selection')throw Error('PAID_SELECTION_ORIGIN_INVALID');
            await readOrder(identity,message.order_id);
            const cfg=await business(identity,'config',{}),state=store.session(event.scope)?.state;
            await observeChat(identity,{id:message.id,order_id:message.order_id},state,cfg,event);
            const latestConfig=await business(identity,'config',{});
            const operation=bindVerifiedPaidSelection(store,identity,message.order_id,event.id,latestConfig);
            store.db.prepare("UPDATE verified_paid_selection_jobs SET status='done' WHERE scope=? AND order_id=?").run(event.scope,message.order_id);
            store.trace(event.scope,event.id,{type:'verified_paid_selection_bound',order_id:message.order_id,operation_id:operation,price_change_executed:false});
            store.finish(event.id,'completed');
          }catch(error){
            const attempt=store.db.prepare('SELECT attempts FROM verified_paid_selection_jobs WHERE scope=? AND order_id=?').get(event.scope,message.order_id)?.attempts||3;
            const retryable=['PAID_SELECTION_UNVERIFIED','MANUAL_PAID_OBSERVATION_STALE'].includes(error.message);
            store.db.prepare('UPDATE verified_paid_selection_jobs SET status=?,next_at=? WHERE scope=? AND order_id=?').run(retryable&&attempt<3?'waiting':'review',Date.now()+(attempt===1?5000:15000),event.scope,message.order_id);
            store.trace(event.scope,event.id,{type:'verified_paid_selection_review',code:/^[A-Z_]+$/.test(error.message)?error.message:'PAID_SELECTION_FAILED'});store.finish(event.id,'payment_review');
          }
          return true;
        }
        if(message.kind==='manual_paid_observed'){
          try{
            if(message.origin!=='verified_manual_payment')throw Error('MANUAL_PAID_ORIGIN_INVALID');
            const result=await manualPaid.associate({identity,order_id:message.order_id,event_id:event.id});
            store.trace(event.scope,event.id,{type:'manual_paid_associated',order_id:message.order_id,operation_id:result.operation_id,price_change_executed:false});
            store.db.prepare("UPDATE manual_paid_attempts SET status='done' WHERE scope=? AND order_id=?").run(event.scope,message.order_id);
            store.finish(event.id,'completed');
          }catch(error){store.trace(event.scope,event.id,{type:'manual_paid_review_required',order_id:message.order_id,code:/^[A-Z_]+$/.test(error.message)?error.message:'MANUAL_PAID_CONTINUATION_UNAVAILABLE'});const retryable=['MANUAL_PAID_COMPLETE_TERMS_REQUIRED','MANUAL_PAID_HISTORY_REQUIRED','MANUAL_PAID_OFFICIAL_EVIDENCE_REQUIRED','MANUAL_PAID_OBSERVATION_STALE'].includes(error.message);const attempt=store.db.prepare('SELECT attempts FROM manual_paid_attempts WHERE scope=? AND order_id=?').get(event.scope,message.order_id)?.attempts||3;store.db.prepare('UPDATE manual_paid_attempts SET status=?,next_at=? WHERE scope=? AND order_id=?').run(retryable&&attempt<3?'waiting':'review',Date.now()+(attempt===1?5000:15000),event.scope,message.order_id);store.finish(event.id,'manual_paid_review');}
          return true;
        }
        if(platformNotice(identity,message)){

          store.trace(event.scope,event.id,{type:'platform_notice_ignored',reason:platformNotice(identity,message)});
          store.finish(event.id,'ignored');return true;
        }
        if(message.kind==='order_paid'){
          const command=store.db.prepare("SELECT * FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract')").get(message.reprice_id,event.scope),frozen=command?JSON.parse(command.body):null;
          if(!frozen||!['wanda','liangpiao'].includes(frozen.provider)||frozen.order_id!==message.order_id)throw Error('PAYMENT_QUOTE_LINK_UNVERIFIED');
          let paid;
          try{paid=await readOrder(identity,frozen.order_id,{chatObservation:true});}
          catch(error){if(requestPaymentStateRefresh(identity,event,error)){store.finish(event.id,'completed');return true;}throw error;}
          if(paid.after_sale_pending||[5,6].includes(paid.status)){store.trace(event.scope,event.id,{type:'payment_event_observed_closed',order_id:paid.order_id,platform_status:paid.status,transactions_authorized:false});store.finish(event.id,'completed_observation');return true;}
          if(paid.buyer_verified&&paid.paid&&[3,4].includes(paid.status)&&!paid.after_sale_pending){
            store.trace(event.scope,event.id,{type:'payment_event_observed_completed',order_id:paid.order_id,platform_status:paid.status,amount_cents:paid.amount_cents,original_operation_status:command.status,transactions_authorized:false});
            store.finish(event.id,'completed_observation');return true;
          }
          if(!paid.paid&&paid.status===1&&requestPaymentStateRefresh(identity,event)){store.finish(event.id,'completed');return true;}
          if(!paid.paid||paid.amount_cents!==frozen.target_amount_cents)throw Error('PAYMENT_FACTS_UNVERIFIED');
          if(['pending','running'].includes(command.status)){
            store.trace(event.scope,event.id,{type:'payment_waiting_for_reprice_receipt',order_id:paid.order_id,operation_id:command.id});
            store.finish(event.id,'payment_waiting');return true;
          }
          if(command.status!=='succeeded'){
            store.trace(event.scope,event.id,{type:'payment_review_required',order_id:paid.order_id,reason:'FROZEN_PAYMENT_OR_OPERATION_UNCONFIRMED'});store.finish(event.id,'payment_review');return true;
          }
          if(command.status==='succeeded')store.linkPayment(event.scope,paid.order_id,command.id);
          if(frozen.provider==='liangpiao'&&!paid.after_sale_pending&&!store.session(event.scope).human){
            try{fulfillment.queue(identity,command.id,await business(identity,'config',{}));}
            catch{store.trace(event.scope,event.id,{type:'procurement_review_required',order_id:paid.order_id});}
          }
          store.trace(event.scope,event.id,{type:'payment_verified',order_id:paid.order_id,amount_cents:paid.amount_cents,paid_at:paid.paid_at});
          const noticeSettings=(await business(identity,'settings_read',{})).values||{};
          if(!paid.after_sale_pending&&!store.session(event.scope).human&&noticeSettings.reception?.enabled!==false)store.enqueue(event.scope,event.id,'text',{identity,text:paidNotice(frozen.provider,noticeSettings.notices),notice_kind:frozen.provider==='liangpiao'?'liangpiao_paid':'wanda_paid',order_id:paid.order_id,expected_amount_cents:frozen.target_amount_cents},'paid-notice-'+event.scope+'-'+paid.order_id);
          store.finish(event.id,'completed');return true;
        }
        const cfgStarted=Date.now();
        const cfg=await business(identity,'config',{}),gateway=gatewayFactory();
        store.trace(event.scope,event.id,{type:'stage_timing',stage:'config_read',source:'business',status:'success',duration_ms:Date.now()-cfgStarted});
        if(!receptionAllowed(identity,cfg)){store.finish(event.id,'paused');return true;}
        if(identity.platform==='xianyu'&&cfg.features?.blacklist?.reply?.trim()){
          const key=JSON.stringify([identity.tenant_id,identity.buyer_id]);let observed=blacklistCache.get(key);
          if(!observed||observed.expires<Date.now()){
            const result=await internalCall(plugin,'/internal/blacklist/query',{tenant_id:identity.tenant_id,peer_unb:identity.buyer_id},secret);
            if(result?.ok!==true||typeof result.blacklisted!=='boolean')throw Error('BLACKLIST_STATUS_UNVERIFIED');
            observed={blocked:result.blacklisted,expires:Date.now()+15000};blacklistCache.set(key,observed);
          }
          if(observed.blocked){store.enqueue(event.scope,event.id,'text',{identity,text:cfg.features.blacklist.reply,notice_kind:'blacklist'},'blacklist-'+event.id);store.finish(event.id,'blacklisted');return true;}
        }
        if(manualRequested(message.text,cfg)){
          const notice=cfg.call_manual?.reply?.trim(),id='manual-'+event.id;
          if(notice)store.enqueue(event.scope,event.id,'text',{identity,text:notice,notice_kind:'manual_handoff'},id);
          store.handoff(event.scope,true,{hours:cfg.manual?.close_after_hours||0,noticeId:notice?id:null,reason:'buyer_request'});
          store.trace(event.scope,event.id,{type:'human_handoff',reason:'buyer_request'});store.finish(event.id,'human');return true;
        }
        // Cancellation is explicit intent from one immutable buyer message.
        // Do not merge it with a second sentence or route it through the model.
        if(await intercept.handle(event.scope,event.id,message,cfg,state)){store.finish(event.id,'completed');return true;}
        const catchUp=!state.bound_order&&!state.order_context&&!state.order_lookup&&!state.order_notice
           &&!state.after_sale_context&&!state.confirmation&&!state.confirmed_purchase
           &&!(state.operations||[]).some(o=>['pending','running','unknown'].includes(o.status));
         const standalone=m=>manualRequested(m.text,cfg)||[cfg.features?.get_ticket_code?.keyword,cfg.features?.order_intercept?.keyword]
           .some(keyword=>keyword?.trim()&&m.text.includes(keyword.trim()));
         // A buyer who has been silent has nothing to merge: do not hold the
         // first message of a fresh turn for the merge window.
         const priorRecent=store.db.prepare("SELECT 1 FROM events WHERE scope=? AND id<>? AND created>? LIMIT 1").get(event.scope,event.id,Date.now()-60000);
         // 图片固定按 2 秒合并窗口：让紧随其后的补充文字并入同一轮。
         // 只有当确实还有排队未处理的消息时，才为连发留 2 秒合并窗口；
         // 单条消息（没有排队）仍然立即处理。
         const burstPending=!!store.db.prepare("SELECT 1 FROM events WHERE scope=? AND id<>? AND status='pending' LIMIT 1").get(event.scope,event.id);
         const mergeSeconds=event.message.image_url?2:(burstPending?2:(priorRecent?(cfg.reception?.takeover_seconds??0):0));
         const collected=collectReceptionText(store,event,mergeSeconds,Date.now(),
           cfg.features?.order_intercept?.keyword?.trim()||'',{catchUp,standalone});
        if(collected.waiting){waitingUntil.set(event.scope,Math.min(collected.deadline,Date.now()+1000));return false;}
        waitingUntil.delete(event.scope);event=collected.event;message=event.message;message.received_at=collected.received_at??event.created;
        if(collected.sources)message.source_events=collected.sources;else delete message.source_events;
        if(message.purchase_context){state.purchase_context=validatePurchaseContext(message.purchase_context);store.save(event.scope,state);}
        const features=cfg.features||{};
        if(message.image_url&&features.recognize_quote?.auto_recognize===false){store.finish(event.id,'recognition_disabled');return true;}
        const codeKeyword=features.get_ticket_code?.keyword?.trim();
        if(codeKeyword&&message.text?.includes(codeKeyword)){
          if(identity.platform==='taobao'){
            const lookup=await taobaoTicketLookup.handle(identity,event.id,message,cfg,state);
            if(!lookup.found)store.enqueue(event.scope,event.id,'text',{identity,text:lookup.text,task_id:state.task_id,order_observation_version:state.order_observation_version??0},'ticket-code-'+event.id);
            store.finish(event.id,'completed');return true;
          }
          const bound=ticketCandidates(store,event.scope,message.order_id);
          if(bound.length===1){
            const saved=bound[0],facts=await readOrder(identity,saved.platform_order_id);
            if(facts.after_sale_pending){store.enqueue(event.scope,event.id,'text',{identity,text:'这笔订单正在核对售后，暂不补发取票信息，请联系店家。'},'ticket-code-'+event.id);store.finish(event.id,'completed');return true;}
            if(!verifiedTicketPayment(facts,saved.amount_cents)||!await verifySupplierTicket(saved,business))throw Error('TICKET_PAYMENT_UNVERIFIED');
            store.enqueue(event.scope,event.id,'image',{identity,png:saved.image_data,notice_kind:'ticket_code_lookup',order_id:saved.platform_order_id,expected_amount_cents:saved.amount_cents,...saved.selector},'ticket-code-'+event.id);
          }else store.enqueue(event.scope,event.id,'text',{identity,text:bound.length>1?'有多笔已出票订单，请发一下需要查询的订单卡。':features.get_ticket_code.no_ticket_reply||'暂未查询到已出票的取票信息。'},'ticket-code-'+event.id);
          store.finish(event.id,'completed');return true;
        }
        if(await offshelf.handle(event.scope,event.id,message,cfg,state)){store.finish(event.id,'completed');return true;}
        await observeChat(identity,message,state,cfg,event);
        reconcileTerms(event.scope,identity,state,event.id);
        if(rememberHumanTerms(state,identity))store.save(event.scope,state);
        if(identity.platform==='xianyu'&&verifiedCloseNotice(state,message)){
          store.trace(event.scope,event.id,{type:'platform_close_notice_suppressed',order_id:state.order_terminal_notice?.order_id||null});
          store.finish(event.id,'ignored_system_notice');return true;
        }
        const pddOrder=pddPaidConversationOrder(identity,state,message);
        state.ticket_delivery_observation=pddDeliveredTicket(store,event.scope,pddOrder);
        const closing=event.created>=sellerClosingStartedAt?sellerClosingCandidate(store,event.scope,identity,state,message,event.created):null;
        if(closing?.already_reminded){store.trace(event.scope,event.id,{type:'receipt_reminder_already_sent',order_id:closing.order_id});store.finish(event.id,'completed');return true;}
        const loop=event.created>=sellerClosingStartedAt&&closing?.basis!=='pdd_receipt_reminder'?closingLoop(store,event.scope,identity,state,message,event.created):null;
        if(loop){store.trace(event.scope,event.id,{type:'closing_loop_suppressed',...loop});store.finish(event.id,'completed');return true;}
        if(closing){
          const body={identity,text:closing.text,reply_kind:'seller_closing',order_id:closing.order_id,task_id:state.task_id,source_message_id:message.id,closing_basis:closing.basis,
            ...(closing.explanation_command_id?{explanation_command_id:closing.explanation_command_id}:{}),order_observation_version:state.order_observation_version??0};
          const duplicate=duplicateHumanAcknowledgement(store,event.scope,{...body,requirement_version:state.requirement_version});
          if(!duplicate)store.enqueueDelivery(event.scope,event.id,state,[{type:'text',body,key:sellerClosingKey(event.id)}]);
          store.trace(event.scope,event.id,{type:duplicate?'duplicate_acknowledgement_suppressed':'seller_closing_queued',order_id:closing.order_id,basis:closing.basis});store.finish(event.id,'completed');return true;
        }
        if(isPaidOrderAcknowledgement(store,event.scope,pddOrder,state,message)){
          store.trace(event.scope,event.id,{type:'paid_order_acknowledgement_ignored',order_id:pddOrder.order_id});
          store.finish(event.id,'ignored');return true;
        }
        if(message.origin==='operator_requote'){
          const original=JSON.parse(store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(message.operator_requote.source_event_id,event.scope).body).message;
          const latest=state.conversation_observation?.messages?.filter(m=>m.direction==='inbound').at(-1);
          if(state.conversation_observation?.status!=='verified'||latest?.message_id!==original.id){store.trace(event.scope,event.id,{type:'operator_requote_aborted',reason:'LATEST_OFFICIAL_BUYER_MESSAGE_CHANGED'});store.finish(event.id,'cancelled');return true;}
        }
        if(message.origin==='operator_order_continuation'){
          const target=message.operator_order_continuation,history=state.conversation_observation;
          const latest=history?.messages?.findLast(m=>m.direction==='inbound');
          if(history?.status!=='verified'||latest?.message_id!==target.source_message_id||state.task_id!==target.task_id
            ||state.bound_order?.order_id!==target.order_id||terminalRecord(store,identity,target.order_id)){
            store.finish(event.id,'cancelled','ORDER_CONTINUATION_CONTEXT_CHANGED');return true;
          }
        }
        if(cfg.reply_stage?.enabled===true&&!message.image_url){
          const contextId=activeConversationOrderId(state,identity,message),observed=observedOrder(state);
          const order=state.order_lookup?.status==='unavailable'&&state.order_lookup.order_id===contextId?null:observed?.order_id===contextId?observed:await currentStageOrder(identity,contextId);
          // A shipped order still needs answers: taking the ticket, entry rules,
          // refunds. Stage limits block transactions, not the conversation.
          const afterSaleQuestion=/(?:取票|票码|二维码|怎么取|怎么用|怎么进|入场|改签|退票|退款|发票|能不能退)/u.test(String(message.text||''));
          if(!afterSaleQuestion&&!consultationAllowed(order,cfg.reply_stage)){store.trace(event.scope,event.id,{type:'reply_stage_paused',maximum:cfg.reply_stage.max_stage});store.finish(event.id,'stage_paused');return true;}
          if(afterSaleQuestion)store.trace(event.scope,event.id,{type:'reply_stage_question_allowed'});
        }
         const queueManualPrice=quote=>{
           const text=manualPriorityReply(quote);
           const body={identity,text,task_id:state.task_id,requirement_version:state.requirement_version,
             order_observation_version:state.order_observation_version??0,manual_quote_message_id:quote.message_id,
             reply_kind:'manual_quote',manual_quote_purpose:'manual_quote',not_before:Date.now()+deliveryDelay(cfg)};
           // A manual quote is deduplicated by (buyer event x quote message x
           // reply purpose). It is never consumed globally: a new buyer price
           // question is a new event and may be answered once more, while a bare
           // acknowledgement must not re-send the same quote over and over.
           const text_=String(message.text||'');
           const priceAsked=/(?:多少钱|多少(?:块|元|钱)|价格|价钱|报价|怎么卖|怎么买|能买吗|可以买吗|还有(?:票|吗|没有)|便宜|优惠|一张|两张|几张)/u.test(text_);
           const repeatAsked=/(?:再说|再发|重发|再讲|没看到|看不到|没收到|再说一遍|再发一遍)/u.test(text_);
           const answeredForEvent=store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='text' AND event_id=? AND status IN ('pending','running','succeeded') AND CAST(json_extract(body,'$.manual_quote_message_id') AS TEXT)=? AND json_extract(body,'$.reply_kind')='manual_quote' LIMIT 1").get(event.scope,event.id,String(quote.message_id));
           const delivered=store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='text' AND status IN ('pending','running','succeeded') AND CAST(json_extract(body,'$.manual_quote_message_id') AS TEXT)=? AND json_extract(body,'$.reply_kind')='manual_quote' LIMIT 1").get(event.scope,String(quote.message_id));
           if(answeredForEvent||!priceAsked&&delivered&&!repeatAsked){
             store.trace(event.scope,event.id,{type:'manual_quote_already_delivered',message_id:quote.message_id,dedupe:'buyer_event_x_quote_x_purpose',transactions_authorized:false});
             store.finish(event.id,'completed');return true;
           }
           store.enqueueDelivery(event.scope,event.id,state,[{type:'text',body,key:'manual-quote:'+event.id+':'+quote.message_id+':manual_quote'}]);
           store.trace(event.scope,event.id,{type:'manual_quote_prioritized',message_id:quote.message_id,transactions_authorized:false});
           store.finish(event.id,'completed');return true;
         };
         const manualPrice=manualPriorityQuote(state,identity,message);
         if(manualPrice&&isQuoteOrCheckoutReply(message.text,true))return queueManualPrice(manualPrice);
        const priceReference=pddOrderPriceReference(identity,state,message);
         if(priceReference){
           const facts=await readPddPriceFacts(identity,priceReference.orderId);
           if(!consultationAllowed(facts,cfg.reply_stage)){store.finish(event.id,'stage_paused');return true;}
           const text=pddOrderPriceReply(facts,identity,priceReference.orderId);
           const body={identity,text,task_id:state.task_id,reply_kind:'order_price_context',offer_id:null,
             order_observation_version:state.order_observation_version??0,not_before:Date.now()+deliveryDelay(cfg)};
           store.enqueueDelivery(event.scope,event.id,state,[{type:'text',body}]);
           store.trace(event.scope,event.id,{type:'order_price_context_reply',found:!!facts,transactions_authorized:false});
           store.finish(event.id,'completed');return true;
         }
         const image=message.image_url||undefined;
        if(isShippingNotice(message)&&deliveryContext(state,message)?.shipped){store.trace(event.scope,event.id,{type:'platform_shipping_notice_ignored'});store.finish(event.id,'ignored');return true;}
        const turnOrderFacts=new Map();
        const readTurnOrder=async(id,signal)=>{const facts=await readOrder(identity,id||message.order_id,{record:false,signal});if(identity.platform==='xianyu'&&facts.buyer_verified===true)turnOrderFacts.set(facts.order_id,facts);return facts;};
        const capabilities={identity,offerDeliveryEvidence:offer=>offerDeliveryEvidence(store,event.scope,state,offer),cancelPendingOfferQuotes:offerId=>{const changed=store.db.prepare("UPDATE commands SET status='cancelled' WHERE scope=? AND type='text' AND status='pending' AND json_extract(body,'$.offer_id')=?").run(event.scope,offerId).changes;if(changed)store.dirty(event.scope);return changed;},completedOrderScene:s=>completedOrderScene(store,identity,s),checkCompletedInquiry:({prior,scene})=>checkCompletedInquiry({store,scope:event.scope,getState:()=>state,eventId:event.id,identity,message,prior,scene}),checkProbe:async probe=>{const latest=(await business(identity,'settings_read',{})).values||{};if(!inquiryProbeAllowed(identity,message,state,env,latest)||store.session(event.scope).human)throw Error('PROBE_DISABLED');checkInquiryProbeCurrent(store,event.scope,event.id,identity,message,state,env,latest,probe?.request_id);operatorRequoteCurrent(identity,message);},imageForVision:()=>productionImage(event.scope,()=>state),conversationImageForVision:id=>conversationImage(event.scope,()=>state,id,event.id),checkTicketImage:(source,candidate)=>checkTicketImage(event.scope,()=>state,source,candidate,event.id),checkConversationImage:source=>checkConversationImage(event.scope,()=>state,source,event.id),checkHumanContinuation:()=>checkHumanContinuation(event.scope,()=>state,event.id),mappingCinema:reference=>mappingCinema(identity,reference,state),isHuman:()=>store.session(event.scope).human,allowProbe:inquiryProbeEntryAllowed(identity,message,env,cfg),fetcher:modelFetcher,
          verifyRecognitionScene:(context,signal)=>verifyRecognitionScene({signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(5000)]),getState:()=>state,context,read:(action,args)=>business(identity,action,args),check:()=>checkHumanContinuation(event.scope,()=>state,event.id)}),
          recognizeImage:async(dataUrl,city,signal)=>{
            let url=message.image_url||(contextImageCurrent(state,state.task_image)?state.task_image.image_url:null);
            if(!url){const uploaded=await internalCall(plugin,'/internal/ticket-image/upload',{tenant_id:identity.tenant_id,accountUnb:identity.shop_id,data:dataUrl.split(',')[1]},secret);url=uploaded.imageUrl;}
            const r=await timedStage(event.scope,event.id,'recognize_url',message.image_url?'buyer_message_url':'uploaded_url',()=>recognitionRead?recognitionRead.read(url,city,signal):business(identity,'recognize',{image_url:url,city_name:city},{signal}));const result=recognitionView(r);
            if(r.show_id&&r.cinema_id)result.show.reference=store.reference(event.scope,'shows',{row:{showId:r.show_id,movieId:r.movie_id,movieName:r.movie_name,hallName:r.hall_name,startTime:r.start_time},cinema_id:r.cinema_id,cinema_name:r.cinema_name});
            return {result};
          },
          liangpiao:(args,s)=>liangpiao(identity,args,s,cfg),
          priceWandaQuote:(quote,s,frozen)=>priceWandaQuote(business,identity,quote,s,frozen),
          wandaPricingContext:s=>verifiedFridayPricingContext(business,identity,s),
          finalizeChannelOffer:offer=>finalizeChannelOffer(store,identity,offer,cfg),
          verifyOfferQuote:(fresh,offer,option)=>verifyOfferQuote(identity,fresh,offer,option),
          readOrder:readTurnOrder,
          bindOrder:async(id,current,signal,verified)=>{const order=verified||await readOrder(identity,id||message.order_id,{record:false,signal});if(!sameOrderIdentity(order.identity,identity)||order.buyer_verified!==true||order.order_id!==(id||message.order_id)||!order.unpaid||order.status!==1||order.after_sale_pending||Date.now()-Date.parse(order.observed_at)>30000)throw Error('ORDER_NOT_UNPAID');
            if(order.observation_only===true){const promoted=await promoteSubmittedBinding({order,current,identity,message,event,store,proofFor:value=>officialOrderReads.get(value),enabled:()=>env.AGENT_REPRICE_ENABLED==='true',readConfig:async()=>{const latest=await business(identity,'config',{});return {...(latest.values||latest),channel_allowed_buyers:latest.channel_allowed_buyers};},mayBind:expected=>{const mirror=manualOrders.get(identity,order.order_id),age=Date.now()-Date.parse(mirror?.observed_at);return !afterSaleHeld(store,event.scope,order.order_id)&&!terminalRecord(store,identity,order.order_id)&&(!mirror||mirror.status===1&&mirror.unpaid===true&&!mirror.paid&&!mirror.paid_at&&!mirror.after_sale_pending&&mirror.amount_cents===expected.amount_cents&&mirror.buyer_verified===true&&sameOrderIdentity(mirror.identity,identity)&&Number.isFinite(age)&&age>=-2000&&age<=30000);}});
              // Only replace this exact turn read after the strict promotion
              // committed its official snapshot. Never discard another read.
              if(turnOrderFacts.has(order.order_id)&&turnOrderFacts.get(order.order_id)!==order)throw Error('ORDER_OBSERVATION_CONFLICT');
              if(turnOrderFacts.has(order.order_id))turnOrderFacts.set(order.order_id,promoted);
              return promoted;
            }
            return order;},
          reprice:async({offer,confirmation,bound_order},current)=>{
            if(afterSaleActive(current)||newInquiryApproved(current)&&current.inquiry_context.awaiting_order)throw Error('ORDER_PHASE_NOT_REPRICEABLE');
             if(humanTermsBoundary(current,identity)||manualPriorityQuote(current,identity,{...message,order_id:null}))throw Error('MANUAL_QUOTE_HAS_PRIORITY');
            assertQuoteRoute(offer.provider,offer.show?.cinema_name);
            if(identity.platform!=='xianyu')return {status:'unsupported',summary:'当前平台暂未接入订单改价，请店家处理'};
            if(env.AGENT_REPRICE_ENABLED!=='true'||cfg.permissions?.auto_reprice!==true)throw Error('REPRICE_DISABLED');
            const order=await readTurnOrder(bound_order.order_id);mergeOrderObservation(current,identity,order);if(!order.unpaid)throw Error('ORDER_NOT_UNPAID');
            const option=offer.options.find(o=>o.label===confirmation.option);
            if(manualPriceNotice(current,order.order_id,offer.delivered_at)&&order.amount_cents!==option.total_price_cents){
              const error=Error('已出现店家改价通知，但平台回读金额仍不一致；停止重复改价，等待核实。');error.code='MANUAL_REPRICE_READBACK_PENDING';throw error;
            }
            if(offer.provider==='wanda'){
              // Order identity, amount and previous write intent still use fresh
              // official facts. Inventory display lag is not a reprice veto.
              if(option.quote?.status!=='quoted'||option.total_price_cents<=0||!sameSeats(option.names,current.request.selected_seats))throw Error('OFFER_PRICE_UNVERIFIED');
              if((current.probe_history||[]).some(p=>['pending','unknown','price_ready'].includes(p.status)))throw Error('PROBE_CLEANUP_PENDING');
            }else{
              const verified=await liangpiao(identity,{action:'quote',reference:offer.provider_reference},current,cfg);
              if(verified.quote)verified.quote=verifyOfferQuote(identity,verified.quote,offer,option);
              if(verified.quote?.total_price_cents!==option.total_price_cents||JSON.stringify(verified.quote?.selected_seats.map(s=>s.seat_id).sort())!==JSON.stringify([...option.seat_ids].sort()))throw Error('LIANGPIAO_PRICE_CHANGED_RECONFIRM');
            }
            const key='reprice-'+offer.offer_id+'-'+order.order_id;
            return store.enqueue(event.scope,event.id,'reprice',{identity,order_id:order.order_id,target_amount_cents:option.total_price_cents,offer_id:offer.offer_id,frozen_offer:frozenOffer(offer),confirmation_message_id:confirmation.message_id,requirement_version:current.requirement_version,expires_at:offerExpiresAt(offer),task_id:offer.task_id,option:option.label,provider:offer.provider,provider_reference:offer.provider_reference,showtime_id:offer.showtime_id,seat_ids:option.seat_ids,not_before:Math.max(Date.now(),event.created+2500)},key);
          }};
        if(identity.platform!=='xianyu'){delete capabilities.bindOrder;delete capabilities.reprice;}
        if(env.AGENT_REPRICE_ENABLED!=='true'||cfg.permissions?.auto_reprice!==true)delete capabilities.reprice;
        const modelConfig=resolveAgentConfig(cfg,env);
        store.trace(event.scope,event.id,{type:'effective_agent_configuration',configuration:publicAgentConfig(cfg,env,identity)});
        const provider=createChatProvider({apiKey:modelConfig.api_key,model:modelConfig.model,endpoint:modelConfig.endpoint,thinking:modelConfig.model.startsWith('deepseek')?false:undefined,maxTokens:2048,fetcher:modelFetcher,onTiming:t=>store.trace(event.scope,event.id,{type:'model_timing',...t})});
        let turnProvider=provider;
        enableAgentInquiry(state,identity);
        const cityStarted=Date.now();
        const cityChanged=!agentInquiry(state)&&await applyBuyerCityCorrection({state,message,identity,readCities:()=>liangpiao(identity,{action:'cities'},state,cfg),patch:applyCustomerRequestPatch});
        store.trace(event.scope,event.id,{type:'stage_timing',stage:'city_correction',source:'liangpiao',status:'success',duration_ms:Date.now()-cityStarted});
        if(cityChanged)store.save(event.scope,state);
        const manualBoundary=humanTermsBoundary(state,identity);
        let submitted=manualBoundary?null:submittedOrderOffer(state,message,identity);
        if(!submitted&&env.AGENT_REPRICE_ENABLED==='true'&&cfg.permissions?.auto_reprice===true){
          const expired=manualBoundary?null:submittedOrderOffer(state,message,identity,Date.now(),{allowExpired:true});
          if(expired&&await renewSubmittedLiangpiao(expired,state,reference=>liangpiao(identity,{action:'quote',reference},state,cfg))){store.save(event.scope,state);store.trace(event.scope,event.id,{type:'submitted_order_quote_revalidated',offer_id:expired.offer.offer_id,order_id:expired.order_id,terms_unchanged:true});submitted=submittedOrderOffer(state,message,identity);}
        }
        if(message.origin==='operator_order_continuation'&&!submitted){store.finish(event.id,'cancelled','ORDER_OR_QUOTE_NOT_CONFIRMABLE');return true;}
        if(submitted?.selection_message_id&&env.AGENT_REPRICE_ENABLED==='true'&&cfg.permissions?.auto_reprice===true){
          submitted=adoptSubmittedSelection(state,submitted);store.save(event.scope,state);
          store.trace(event.scope,event.id,{type:'submitted_delivered_option_selected',offer_id:submitted.offer.offer_id,source_offer_id:submitted.offer.delivery_source_offer_id,selection_message_id:submitted.selection_message_id,card_message_id:submitted.card_message_id});
        }
        if(submitted&&env.AGENT_REPRICE_ENABLED==='true'&&cfg.permissions?.auto_reprice===true)turnProvider=continuationProvider(provider,submitted);
        if(message.origin==='operator_requote'){
          delete capabilities.bindOrder;delete capabilities.reprice;
          const target=message.operator_requote;
          const steps=[{name:'find_wanda_show',args:{}},{name:'select_wanda_show',args:{showtime_id:target.showtime_id}},{name:'query_wanda_seats',args:{}},{name:'quote_selected_seats',args:{selected_seats:target.selected_seats,present_offer:true}}];let at=0;
          turnProvider={async *stream(){const step=steps[at++];yield step?{type:'completion',message:{role:'assistant',content:null,tool_calls:[{id:'operator-step-'+at,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args)}}]}}:{type:'completion',message:{role:'assistant',content:'已按兴安盟的正确影院复核，当前票价尚未核实，请先不要付款。'}};}};
        }
        let quoteRetry=pddQuoteRetry(store,event,state,identity,message);
        if(quoteRetry?.waiting){
          await delay(650);
          quoteRetry=pddQuoteRetry(store,event,state,identity,message);
        }
        if(quoteRetry?.seats){
          capabilities.allowProbe=false;delete capabilities.bindOrder;delete capabilities.reprice;
          const steps=[{name:'query_wanda_seats',args:{}},{name:'quote_selected_seats',args:{selected_seats:quoteRetry.seats,present_offer:true}}];
          let at=0;
          turnProvider={async *stream({messages=[]}){
            const attempted=at++;
            let step=steps[attempted];
            if(attempted===1){
              const observation=messages.at(-1);
              let inventory;
              try{inventory=JSON.parse(observation?.content||'null');}catch{}
              if(observation?.role!=='tool'||inventory?.status!=='verified')step=null;
            }
            yield {type:'completion',message:step?
              {role:'assistant',content:null,tool_calls:[{id:'pdd-current-quote-'+at,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args)}}]}:
              {role:'assistant',content:'本次选座尚未重新核实到有效报价，请先不要付款。'}};
          }};
          store.trace(event.scope,event.id,{type:'pdd_undelivered_quote_followup',transactions_authorized:false});
        }
        recognitionRead=prepareRecognitionRead({identity,state,message,read:(url,city,signal)=>business(identity,'recognize',{image_url:url,city_name:city},{signal}),onEvent:e=>store.trace(event.scope,event.id,e)});
        // 处理期间买家又发来的纯文字消息：在下一轮模型调用里一并呈现，
        // 由同一个 Agent 结合当前任务判读（不新增裁决调用、不加语义规则）。
        // 截图/订单类内容无法在本轮呈现，保持 pending，交给它自己那一轮处理。
        const absorbedEventIds=new Set();
        const absorbNewerMessages=inner=>({
          async *stream(args){
            try{
              const rows=store.db.prepare("SELECT id,body FROM events WHERE scope=? AND rowid>(SELECT rowid FROM events WHERE id=?) AND status='pending' ORDER BY created,rowid").all(event.scope,event.id);
              const lines=[],ids=[];
              for(const row of rows){
                if(absorbedEventIds.has(row.id))continue;
                let payload=null;try{payload=JSON.parse(row.body)?.message||null;}catch{}
                if(!payload)continue;
                if(payload.image_url||payload.kind||payload.order_id)continue;
                const text=String(payload.text||'').trim();
                if(!text)continue;
                lines.push(text);ids.push(row.id);
              }
              if(lines.length){
                for(const id of ids){absorbedEventIds.add(id);try{store.finish(id,'merged');}catch{}}
                try{store.trace(event.scope,event.id,{type:'midturn_messages_absorbed',event_ids:ids,count:lines.length,transactions_authorized:false});}catch{}
                args={...args,messages:[...args.messages,{role:'system',content:`买家在你处理期间又发来 ${lines.length} 条消息。结合当前任务判断这些是新需求、补充信息、催促还是应答，并在本轮回复里一并处理：\n`+lines.map((t,i)=>`${i+1}. ${t}`).join('\n')}]};
              }
            }catch{}
            yield* inner.stream(args);
          }
        });
        const result=await turn({state,message:{...message,image},env,gateway,provider:absorbNewerMessages(turnProvider),capabilities,config:{...cfg,knowledge:JSON.stringify(cfg.knowledge||{}),reprice_disclosure:true},persist:s=>{const startedPersist=Date.now();const result=store.saveObservedTurn(event.scope,s,[...turnOrderFacts.values()]);turnOrderFacts.clear();state=s;const persistMs=Date.now()-startedPersist;if(persistMs>=200)try{store.trace(event.scope,event.id,{type:'persist_timing',duration_ms:persistMs});}catch{}return result;},onEvent:e=>{if(e.type!=='delta')store.trace(event.scope,event.id,e);}});
        if(store.session(event.scope).human){store.finish(event.id,'human');return true;}
        if(result.suppressed){store.finish(event.id,'qa_disabled');return true;}
         reconcileTerms(event.scope,identity,state,event.id);
         reconcileUnknownTicketLink(store,event.scope,identity,state,event.id);
        if(rememberHumanTerms(state,identity))store.save(event.scope,state);
         const replyManualPrice=manualPriorityQuote(state,identity,message);
         if(replyManualPrice&&(result.offer||result.retained_offer_id||result.price_reference||isQuoteOrCheckoutReply(result.reply)))
           return queueManualPrice(replyManualPrice);
         const termsBoundary=humanTermsBoundary(state,identity);
         if(termsBoundary){
           // INVARIANT: under manual terms a reply may be sent only when it adds
           // no new transaction condition. The gate has exactly two axes: price
           // (asserting/changing a price or discount) and delivery (issue
           // deadline, price difference, refund promise, compensation). A
           // payment verification or issuance-progress fact carries neither
           // axis and is released; a price statement needs a structurally
           // verified echo of the operator's own quote.
           const gate=manualTermsReplyGate({state,identity,text:result.reply,proof:termsBoundary,
             offer:result.offer,price_reference:result.price_reference,retained_offer_id:result.retained_offer_id});
           if(gate.hold){
             store.trace(event.scope,event.id,{type:'manual_terms_priority_held',reason:gate.code,purpose:gate.purpose,axes:gate.axes,transactions_authorized:false});
             store.finish(event.id,'manual_terms');return true;
           }
           store.trace(event.scope,event.id,{type:gate.purpose==='manual_quote_echo'?'manual_terms_followed':'manual_terms_allowed',purpose:gate.purpose,code:gate.code,transactions_authorized:false});
         }
         const undelivered=automaticPresentationRecovery(identity,result,state);
         if(undelivered){
           try{
             await refreshPresentationHistory(identity,event,undelivered.offer_id);
             const recovered=await recoverPresentation({store,identity,eventId:event.id,offerId:undelivered.offer_id,readInventory:showtimeId=>gateway.read('/api/showtime/seats',{showtimeId}),allowCurrentRunning:true});
             const png=await business(identity,'rasterize',{svg:recovered.image.svg});
             await refreshPresentationHistory(identity,event,undelivered.offer_id);
             queueRecoveredPresentation(store,identity,recovered,png.png,'automatic-'+message.id.replace(/[^a-zA-Z0-9_-]/g,'_'),{allowCurrentRunning:true});
             store.finish(event.id,'completed');return true;
           }catch(error){
             const code=/^[A-Z_]+$/.test(error.message)?error.message:'PRESENTATION_REFRESH_FAILED';
             store.trace(event.scope,event.id,{type:'presentation_recovery_held',code});
             if(code==='PRESENTATION_NEWER_MESSAGE'){store.finish(event.id,'cancelled',code);return true;}
             // No verified replacement exists. Do not send a correction which
             // claims a newer quote, or interfere with a seller's manual reply.
             store.finish(event.id,'presentation_review',code);return true;
           }
         }
        if(cfg.channel_reception?.reply_mode==='仅报价卡片'&&!result.offer&&!result.price_reference){store.finish(event.id,'quote_only');return true;}
        if(result.offer?.provider==='wanda'&&(pddQuoteShop(identity)||identity.platform==='xianyu'&&identity.shop_id==='2313315754')){
          const offer=state.offers.find(item=>item.offer_id===result.offer.offer_id);
          const inventory=state.seat_result;
          if(offer&&offer.status!=='delivered'&&inventory?.showtime&&String(inventory.showtime.showtime_id)===String(offer.showtime_id)&&
            String(inventory.showtime.cinema_id)===String(offer.show?.cinema_id)&&inventory.showtime.cinema_id){
            const ids=new Set(offer.options.flatMap(option=>option.seat_ids||[]).map(String));
            offer.quote_seat_attributes=Object.fromEntries((inventory.all_seats||[]).filter(seat=>ids.has(String(seat.seat_id))&&
              typeof seat.wplus_only==='boolean').map(seat=>[String(seat.seat_id),seat.wplus_only]));
          }
          if(offer&&offer.status!=='delivered'){
            const archived=store.db.prepare("SELECT body FROM offer_archive WHERE scope=? AND json_extract(body,'$.showtime_id')=? AND json_extract(body,'$.status') IN ('queued','delivered')")
              .all(event.scope,offer.showtime_id??null).map(row=>JSON.parse(row.body));
            const conflict=sameSeatQuoteConflict(offer,archived);
            if(conflict){
              offer.status='review';store.save(event.scope,state);
              recordCheckoutReview(store,{id:'seat-price:'+offer.offer_id,scope:event.scope,eventId:event.id,
                kind:'seat_price',code:'SAME_SEAT_PRICE_CONFLICT',detail:{...conflict,seller_message:'同一场次和座位的有效报价相差超过 0.50 元，请核对价格。'}});
              store.finish(event.id,'presentation_review','SAME_SEAT_PRICE_CONFLICT');return true;
            }
          }
        }
        const chosen=state.confirmation?.message_id===message.id?state.confirmation:null;
        const retained=state.offers.find(o=>o.offer_id===result.retained_offer_id&&o.options?.length===1&&matchingPurchase(state,o,o.options[0],message));
        const offer=result.offer||state.offers.find(o=>o.offer_id===chosen?.offer_id)||retained;
        const option=offer?.options?.find(o=>o.label===chosen?.option)||(offer?.options?.length?offer.options[0]:null);
        const product=offer&&offerPurchaseProduct(offer,cfg.channel_purchase);
        // A quote can now carry the purchase card immediately. The buyer does not
        // need to send a separate "可以": the card is the order link, and the
        // existing product/amount/quantity/dedupe/receipt checks still apply.
        const quotedOffer=!!result.offer&&!!offer&&offer.offer_id===result.offer.offer_id&&!!option;
        const confirmedPurchase=!!offer&&!!option&&(
          state.confirmation?.purchase_confirmed===true&&state.confirmation.offer_id===offer.offer_id&&state.confirmation.option===option.label||
          offer.alternative_recommendation&&chosen?.offer_id===offer.offer_id&&chosen.purchase_confirmed===true);
        const optionSpecified=offer?.options?.length===1||chosen?.offer_id===offer?.offer_id&&chosen?.purchase_confirmed===true&&chosen?.option===option?.label;
        const canSendCard=offer&&option&&message.origin!=='operator_requote'&&(confirmedPurchase||quotedOffer)&&(identity.platform!=='pinduoduo'||optionSpecified);
        const purchase=canSendCard?purchaseCard(identity,offer,option,product):null;
        const immediateCard=freshQuoteCard(identity,event,offer,startedAt,quotedOffer);
        const card=purchase&&!purchase.blocked?{...purchase,...(immediateCard?{pdd_on_quote_card_version:1,quote_card_offer_sha256:cardOfferSignature(offer,option)}:{})}:null;
        const rendered=result.offer?result.reply:postDeliveryReply(withoutUnsupportedHumanProgress(result.reply),state,message);
        let text=result.price_reference?rendered:identity.platform==='taobao'?taobaoPurchaseReply(identity,state,message,rendered,cfg,taobaoPickupDelivery(store,identity,activeConversationOrderId(state,identity,message))):channelPurchaseReply(identity,state,message,rendered,cfg);
        text=guardFollowupReply(text,{state,identity,message,deliveries:followupDeliveryEvidence(store,identity,activeConversationOrderId(state,identity,message))});
        text=calendarReply(configuredCheckoutReply(text,identity,cfg,state,message),state,message);
        text=completedOrderReply(identity,state,message,text)??text;
        text=guardPendingPriceClaim(guardMissingOrderClaim(text,state,identity,message),state,identity);
        text=guardXianyuRepriceReply(identity,state,message,text);
        text=pddCheckoutReply(store,identity,state,message,text,cfg);
        if(result.offer?.provider==='wanda'&&(pddQuoteShop(identity)||identity.platform==='xianyu'&&identity.shop_id==='2313315754')){
          const priorReference=store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='text' AND status='succeeded' AND json_extract(body,'$.task_id')=? AND json_extract(body,'$.seat_reference.showtime_id')=? AND json_extract(body,'$.text') LIKE '%参考价%' LIMIT 1")
            .get(event.scope,state.task_id,String(result.offer.showtime_id||''));
          if(priorReference){
            const sources=result.offer.options.flatMap(option=>option.quote?.selected_seats||[]);
            const original=sources.filter(seat=>/^official_original_/u.test(seat.price_basis||'')||/official_original/u.test(seat.source||''));
            const basis=original.length===sources.length&&sources.length?'按本场普通票价核算':original.length?
              '不同座位分别按核实的会员价或普通票价核算':sources.length&&sources.every(seat=>/wplus|member/iu.test(seat.source||''))?
              '按本场会员价核算':'已按本场实际选座和张数重新核价';
            text+=`\n刚才是参考价，这次${basis}，以上面的总价为准。`;
          }
        }
        const supportedReply=withoutUnsupportedHumanProgress(text);
        if(supportedReply!==text){store.trace(event.scope,event.id,{type:'unsupported_human_progress_removed'});text=supportedReply;}
         const night=result.offer&&nightNotice(cfg,state);if(night)text+='\n'+night;
        let formalDuplicate=false;
        if(result.offer&&(pddQuoteShop(identity)||identity.platform==='xianyu'&&identity.shop_id==='2313315754')&&
          duplicateFormalQuote(store,event.scope,result.offer,text,message.text)){
          const own=state.offers.find(o=>o.offer_id===result.offer.offer_id);
          if(own?.status==='draft'&&!onQuoteCard({...card,identity})){own.status='duplicate';store.save(event.scope,state);}
          store.trace(event.scope,event.id,{type:'duplicate_formal_quote_suppressed',offer_id:result.offer.offer_id});
          formalDuplicate=true;
        }
        if(result.offer&&!formalDuplicate){
          const o=state.offers.find(o=>o.offer_id===result.offer.offer_id);o.source_message_id=message.id;
          o.reminder_policy=reminderPolicy(cfg);
          o.status='queued';store.save(event.scope,state);
        }
        if(card&&onQuoteCard({...card,identity})){
          const placement=purchaseCardPlacement({store,scope:event.scope,event,offer,card:{identity,...card},state});
          const prior=store.db.prepare("SELECT status FROM commands WHERE scope=? AND type='goods_card' AND json_extract(body,'$.quote_id')=? LIMIT 1").get(event.scope,card.quote_id);
          if(placement.source&&!placement.paidOrder&&!prior){
            const own=state.offers.find(o=>o.offer_id===offer.offer_id);
            own.status='queued';own.source_message_id=message.id;store.save(event.scope,state);
            store.enqueue(event.scope,event.id,'goods_card',{identity,...card,source_event_id:event.id,not_before:Date.now(),
              order_observation_version:state.order_observation_version??0,checkout_chain_version:1},cardCommandKey(card.quote_id));
            store.enqueue(event.scope,event.id,'text',{identity,text:cardCheckoutTerms(card),reply_kind:'card_terms',
              offer_id:offer.offer_id,task_id:offer.task_id,requirement_version:offer.requirement_version,option:card.option,quote_id:card.quote_id,
              quote_card_offer_sha256:card.quote_card_offer_sha256,pdd_on_quote_card_version:1,source_command_id:cardCommandKey(card.quote_id),
              order_observation_version:state.order_observation_version??0},'card-terms:'+card.quote_id);
            store.trace(event.scope,event.id,{type:'purchase_card_enqueued',offer_id:offer.offer_id,quote_id:card.quote_id,
              source_event_id:event.id,source:'on_quote',attempt:0,presentation_required:false});
          }
        }
        const reference=result.seat_reference?Object.fromEntries(['map_id','task_id','requirement_version','showtime_id','cinema_id','expires_at','reference_only','price_confirmed'].map(key=>[key,result.seat_reference[key]])):null;
        const delivery={identity,...(onQuoteCard({...card,identity})?{pdd_on_quote_presentation_version:1}:{}),order_observation_version:state.order_observation_version??0,task_id:state.task_id,offer_id:result.offer?.offer_id||null,not_before:Date.now()+deliveryDelay(cfg),...(result.offer||reference?{presentation_policy:'quote-preview-20261204-r1'}:{}),...(reference?{seat_reference:reference}:{})};
        const parts=[{type:'text',body:{...delivery,text,reply_kind:reference?'seat_reference':message.image_url?'screenshot_quote':result.reply_kind||'consultation'}}];
        const paymentWarning=paymentWarningSnapshot(identity,state,message,text);
        if(paymentWarning){parts[0].body.payment_warning=paymentWarning;store.trace(event.scope,event.id,{type:'payment_warning_snapshot',...paymentWarning});}
        if(result.image){const png=await business(identity,'rasterize',{svg:result.image.svg});parts.push({type:'image',body:{...delivery,png:png.png}});}
        const checkoutGuide=!result.image&&!result.offer&&!reference&&checkoutGuidePart(identity,state,message,text,delivery);
        if(checkoutGuide){parts[0].body.text+='\n'+checkoutGuideCaption;parts.push(checkoutGuide);}
        if(message.origin==='operator_requote')operatorRequoteCurrent(identity,message);
        if(text===PDD_PAYMENT_FOUND_TEXT&&parts.length===1&&!result.offer&&!reference){
          const paidOrder=pddPaidConversationOrder(identity,state,message);
          if(paidOrder){
            parts[0].key='pdd-payment-found:'+event.scope+':'+paidOrder.order_id;
            parts[0].body.payment_notice_order_id=paidOrder.order_id;
          }
        }
        const replyBody={...parts[0].body,requirement_version:state.requirement_version};
        const replyCurrent={eventId:event.id,created:event.created};
        const duplicate=parts.length===1&&(!text||duplicatePaymentWarning(store,event.scope,paymentWarning,state,Date.now(),replyCurrent)||duplicateHumanAcknowledgement(store,event.scope,replyBody)||!(cfg.features?.reply?.greeting_configured===true&&cfg.features.reply.greeting_interval_hours===0)&&duplicatePlainReply(store,event.scope,replyBody,Date.now(),message.text,replyCurrent));
        if(formalDuplicate){store.save(event.scope,state);}else if(duplicate){store.trace(event.scope,event.id,{type:'duplicate_plain_reply_suppressed'});store.save(event.scope,state);}else store.enqueueDelivery(event.scope,event.id,state,parts);
        // A card confirmed on a later buyer message still belongs to the offer's
        // original presentation event. That event owns the quote text/image
        // parents and the desktop channel row, so the normal card/terms enqueue
        // and predecessor gate are reused unchanged.
        // A card confirmed on a later buyer message still belongs to the offer's
        // original presentation event. That event owns the quote text/image
        // parents and the desktop channel row, so the normal card/terms enqueue
        // and predecessor gate are reused unchanged.
        const placement=card?purchaseCardPlacement({store,scope:event.scope,event,offer,card,state}):null;
        const cardAlready=card?store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='goods_card' AND status IN ('pending','running','succeeded','unknown') AND json_extract(body,'$.quote_id')=?").get(event.scope,card.quote_id):null;
        const priorCards=card?store.db.prepare("SELECT COUNT(*) n FROM commands WHERE scope=? AND type='goods_card' AND json_extract(body,'$.quote_id')=?").get(event.scope,card.quote_id).n:0;
        if(card&&!placement.source){
          store.trace(event.scope,event.id,{type:'purchase_card_source_event_missing',offer_id:offer.offer_id,quote_id:card.quote_id,source_event_id:placement.eventId});
        }else if(card&&placement.paidOrder){
          store.trace(event.scope,event.id,{type:'purchase_card_skipped_already_paid',offer_id:offer.offer_id,quote_id:card.quote_id,order_id:placement.paidOrder.order_id,amount_cents:placement.paidOrder.amount_cents});
        }else if(card&&cardAlready){
          store.trace(event.scope,event.id,{type:'purchase_card_already_present',offer_id:offer.offer_id,quote_id:card.quote_id});
        }else if(card&&!onQuoteCard({...card,identity})){
          const tracked=pddQuoteShop(identity)&&event.created>=startedAt;
          const attempt=priorCards?priorCards:0;
          store.trace(event.scope,event.id,{type:'purchase_card_enqueued',offer_id:offer.offer_id,quote_id:card.quote_id,source_event_id:placement.eventId,source:formalDuplicate?'duplicate_quote':'quote',attempt});
          store.enqueue(event.scope,event.id,'goods_card',{identity,...card,source_event_id:placement.eventId,not_before:Date.now()+6000,order_observation_version:state.order_observation_version??0,
            ...(tracked?{checkout_chain_version:1}:{})},cardCommandKey(card.quote_id,attempt));
          // The card's payment and quantity words travel as their own message and
          // sit AFTER the card, so the existing same-event predecessor gate keeps
          // them pending until the card is confirmed on the wire. A refused or
          // cancelled card never lets "商品卡数量选N件" reach the buyer; the quote
          // text and seat map above do not depend on the card and still go out.
          store.enqueue(event.scope,event.id,'text',{identity,text:cardCheckoutTerms(card),reply_kind:'card_terms',
            order_observation_version:state.order_observation_version??0},'card-terms:'+card.quote_id+(attempt?':'+attempt:''));
        }else if(purchase?.blocked||pddQuoteShop(identity)&&offer&&!card){
          const code=purchase?.blocked||(!canSendCard?'WAITING_FOR_BUYER_OPTION':!product?.goods_id||!product?.sku_id?'PRODUCT_REQUIRED':'PURCHASE_CARD_DISABLED');
          store.trace(event.scope,event.id,{type:'purchase_card_blocked',offer_id:offer.offer_id,code,transactions_authorized:false});
          if(pddQuoteShop(identity)&&(code==='PRODUCT_REQUIRED'||purchase?.blocked&&code!=='SEAT_AVAILABILITY_PENDING'))recordCheckoutReview(store,{
            id:'pdd-card-config:'+offer.offer_id,scope:event.scope,eventId:event.id,kind:'pdd_card',code,
            detail:{offer_id:offer.offer_id,seller_message:'本次报价缺少可用商品卡，请核对商品和规格。'}});
        }
        if(message.origin!=='operator_requote')greetings.queue(identity,event.id,message,state,cfg);
        store.finish(event.id,'completed');return true;
      }catch(e){
        const code=/^[A-Z][A-Z0-9_]{0,79}$/.test(e.code||e.message||'')?(e.code||e.message):'RUNTIME_FAILED';
        store.trace(event.scope,event.id,{type:'run_error',code,diagnostic:safeDiagnostic(e)});store.finish(event.id,'failed',code);
        if(isBudgetFailure(code)){
          // Degraded reply + durable recovery task. The reply still has to pass
          // outbound authorization like any other text command.
          try{
            const recovery=planBudgetFailure({store,scope:event.scope,eventId:event.id,identity,messageId:message.id,reason:code,humanActive:!!store.session(event.scope).human,buyerChanged:!!store.db.prepare('SELECT 1 FROM events WHERE scope=? AND created>? LIMIT 1').get(event.scope,event.created)});
            store.trace(event.scope,event.id,{type:'budget_failure_handled',reason:code,action:recovery.plan.action,fallback_sent:recovery.sent,recovery_id:recovery.recoveryId||null,transactions_authorized:false});
          }catch(error){store.trace(event.scope,event.id,{type:'budget_failure_handle_error',code:error.message});}
        }
        if(identity.platform==='xianyu'&&identity.shop_id==='2313315754'&&message.image_url&&!message.kind&&!message.origin)
          store.trace(event.scope,event.id,{type:'inquiry_screenshot_failure',code:/IMAGE|RECOGNIZ|VISION/u.test(code)?'RECOGNITION_FAILED':'INQUIRY_INTERRUPTED',detail:code,source_message_id:message.id,transactions_authorized:false});
        state=store.session(event.scope)?.state||state;
        if(!isBudgetFailure(code)&&message.origin!=='operator_requote'&&!store.session(event.scope).human){const notice=failureNotice(identity,state,message,{scope:event.scope,eventId:event.id,code,causeCode:safeDiagnostic(e).cause_code});if(notice)store.enqueue(event.scope,event.id,'text',notice.body,notice.key);}
        return true;
      }
    }finally{if(recognitionRead)await recognitionRead.close();if(claimedScope)activeScopes.delete(claimedScope);else busy=false;}
  }
  function cardDeliveryReview(row,card,code){
    return recordCheckoutReview(store,{id:'pdd-card:'+card.quote_id,scope:row.scope,eventId:row.event_id,
      kind:'pdd_card',code,detail:{offer_id:card.offer_id,quote_id:card.quote_id,command_id:row.id,
        seller_message:'报价对应的商品卡未确认送达，请先核对官方聊天和商品规格，再决定如何处理。'}});
  }
  function followCardReceipt(row,card,result){
    if(!pddQuoteShop(card.identity)||card.checkout_chain_version!==1||result.status==='succeeded')return;
    const attempt=card.checkout_retry_attempt||0,delay=cardRetryDelay(result,attempt);
    const code=result.diagnostic?.authorization_code||result.code||(result.status==='unknown'?'PDD_CARD_DELIVERY_UNKNOWN':
      /^not-submitted-/u.test(result.evidence_ref||'')?'PDD_CARD_NOT_SUBMITTED':'PDD_CARD_DELIVERY_FAILED');
    const state=store.session(row.scope)?.state,offer=state?.offers.find(o=>o.offer_id===card.offer_id);
    const nextAt=Date.now()+delay;
    const canRetry=delay&&(offer?.status==='delivered'||quoteCardOfferCurrent(card,state,offer))&&!offerExpired(offer,nextAt)&&offer.requirement_version===state.requirement_version&&
      state.order_observation_version===card.order_observation_version&&!store.session(row.scope).human&&
      !store.db.prepare("SELECT 1 FROM commands WHERE event_id=? AND scope=? AND type='goods_card' AND status='succeeded' AND json_extract(body,'$.quote_id')=?").get(row.event_id,row.scope,card.quote_id);
    store.trace(row.scope,row.event_id,{type:'purchase_card_delivery_failed',offer_id:card.offer_id,quote_id:card.quote_id,
      command_id:row.id,code,attempt:attempt+1,retry_scheduled:Boolean(canRetry)});
    if(canRetry){
      const next={...card,checkout_retry_attempt:attempt+1,not_before:nextAt};
      store.enqueue(row.scope,row.event_id,'goods_card',next,cardCommandKey(card.quote_id,attempt+1));
    }else cardDeliveryReview(row,card,code);
  }
  function reviewUnfinishedCard(){
    const row=store.db.prepare(`SELECT c.*, (SELECT json_extract(t.event,'$.code') FROM trace t WHERE t.event_id=c.event_id
      AND json_extract(t.event,'$.command_id')=c.id AND json_extract(t.event,'$.type') IN ('goods_card_expired','goods_card_quote_cancelled') ORDER BY t.id DESC LIMIT 1) lifecycle_code
      FROM commands c WHERE c.type='goods_card' AND c.status IN ('cancelled','unknown')
      AND ((json_extract(c.body,'$.checkout_chain_version')=1 AND EXISTS(SELECT 1 FROM offer_archive o WHERE o.scope=c.scope
      AND o.offer_id=json_extract(c.body,'$.offer_id') AND json_extract(o.body,'$.status')='delivered')) OR lifecycle_code IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM checkout_reviews r WHERE r.id='pdd-card:'||json_extract(c.body,'$.quote_id'))
      AND NOT EXISTS(SELECT 1 FROM commands newer WHERE newer.scope=c.scope AND newer.type='goods_card' AND
      json_extract(newer.body,'$.quote_id')=json_extract(c.body,'$.quote_id') AND newer.status IN ('pending','running','succeeded'))
      ORDER BY c.created LIMIT 1`).get();
    if(!row)return false;
    return cardDeliveryReview(row,JSON.parse(row.body),row.lifecycle_code||(row.status==='unknown'?'PDD_CARD_DELIVERY_UNKNOWN':'PDD_CARD_CANCELLED'));
  }
  async function applyReceiptEffects(row,result){
    const id=row.id,body=JSON.parse(row.body),session=store.session(row.scope);
    const manualDelivery=manuallyDeliveredImage(row,result);
    if(session?.state&&!session.human&&attachQuoteAck(session.state,row,result))store.save(row.scope,session.state);
    if(session?.state&&rememberCheckoutNoticeAck(session.state,row,result))store.save(row.scope,session.state);
    if(row.type==='goods_card')followCardReceipt(row,body,result);
    if(row.type==='goods_card'&&onQuoteCard(body)&&result.status==='succeeded'&&result.message_id){
      const state=store.session(row.scope)?.state,offer=state?.offers.find(o=>o.offer_id===body.offer_id);
      if(offer&&offer.options.some(o=>o.label===body.option&&cardOfferSignature(offer,o)===body.quote_card_offer_sha256)){
        offer.card_delivery_evidence={command_id:row.id,message_id:result.message_id,observed_at:result.observed_at,quote_id:body.quote_id,offer_sha256:body.quote_card_offer_sha256};
        store.save(row.scope,state);
      }
    }
    if(result.status==='succeeded'&&body.offer_id&&!(row.type==='goods_card'&&onQuoteCard(body))){
      const pending=store.db.prepare("SELECT COUNT(*) n FROM commands WHERE event_id=? AND type IN ('text','image') AND status!='succeeded'").get(row.event_id).n;
      const state=session.state,o=state?.offers.find(o=>o.offer_id===body.offer_id);
      const total=store.db.prepare("SELECT COUNT(*) n FROM commands WHERE event_id=? AND type IN ('text','image')").get(row.event_id).n;
      const sameOfferParts=(body.identity?.platform==='pinduoduo'||body.identity?.platform==='xianyu'&&body.identity.shop_id==='2313315754')&&!body.notice_kind&&row.created>=startedAt;
      if(o&&(sameOfferParts?xianyuQuotePartsDelivered(store,row,body):!pending&&total===body.delivery_parts)){
        const firstDelivery=o.status!=='delivered';o.status='delivered';o.delivered_at=o.delivered_at||new Date().toISOString();
        if(firstDelivery&&body.notice_kind==='second_quote')state.task_history=[...(state.task_history||[]),{role:'assistant',content:body.text,at:o.delivered_at}];
        store.save(row.scope,state);if(!body.presentation_only)reminders.registerOffer(row.scope,row.event_id,o);
      }
    }
    greetings.receipt({...body,id:row.id},result);
    fulfillment.receipt({...body,id:row.id},result);
    guide.receipt({...body,id:row.id},result);
    if(row.type==='ship'&&body.identity?.platform==='pinduoduo')applyShippingObservation(store,row,result);
    if(body.resolution_id)await resolution.receipt({...body,id:row.id,type:row.type},result);
    if(!manualDelivery&&['issuance','lp_ticket'].includes(body.notice_kind)&&result.status==='succeeded'&&result.message_id)guide.register(row.scope,row.event_id,body,row.id);
    if(['issuance','lp_ticket'].includes(body.notice_kind)&&result.status==='succeeded'&&result.message_id){
      if(!manualDelivery)reminders.registerTicket(row.scope,row.event_id,{...body,id:row.id});shipping.afterDelivery(row.scope,row.event_id,body,row.id);
      if(!manualDelivery)queuePddWandaNotice(store,row,body);
      else store.trace(row.scope,row.event_id,{type:'manual_ticket_image_reconciled',command_id:row.id,platform_order_id:body.order_id,message_id:result.message_id,resent:false});
    }
    if(body.notice_kind==='lp_ready'&&body.shipping_policy==='pdd-lp-notice-ack-v1'&&result.status==='succeeded'&&result.message_id)shipping.afterDelivery(row.scope,row.event_id,body,row.id);
    if(body.notice_kind==='lp_ready'&&body.shipping_policy==='taobao-lp-notice-ack-v1'&&result.status==='succeeded'&&result.message_id){
      try{await taobao.queueShipment(body.identity,body.order_id);}
      catch(error){
        if(!['TB_TICKET_DELIVERY_PROOF_REQUIRED','TB_ALREADY_SHIPPED_OR_NOT_PAID','TB_ORDER_OPERATION_UNRESOLVED'].includes(error.message))throw error;
        store.trace(row.scope,row.event_id,{type:'taobao_shipping_held',order_id:body.order_id,reason:'TAOBAO_SHIPPING_HELD',cause:error.message});
      }
    }
      if(row.type==='reprice'&&result.status==='succeeded'&&result.amount_cents===body.target_amount_cents&&!session.human){
      store.enqueue(row.scope,row.event_id,'text',{identity:body.identity,notice_kind:'reprice_ready',source_command_id:id,order_id:body.order_id,target_amount_cents:body.target_amount_cents,text:`已改为${(result.amount_cents/100).toFixed(2)}元，可以付款了。`},id+'-notice');
    }
    return result;
  }
  const receiptEffects=createReceiptEffects({store,apply:applyReceiptEffects});
  const sendOutcomeReview=createSendOutcomeReview({store,epoch:startedAt,readHistory:async(identity,{row,body})=>{
    if(identity.platform!=='xianyu')return store.session(row.scope)?.state?.conversation_observation;
    const messages=await internalCall(plugin,'/internal/messages/read',{tenant_id:identity.tenant_id,shop_id:identity.shop_id,buyer_id:identity.buyer_id,chat_id:identity.chat_id},secret,4000);
    return observeConversation(messages,{identity,taskId:body.task_id,since:row.created-2000,now:Date.now(),ownIds:[]});
  },resolve:async(row,value)=>{
    // Reuse the ordinary receipt projection: one durable outcome plus the usual
    // local follow-ups. It never calls a platform send or retries the command.
    try{await receipt(row.id,value);}catch{/* the durable effects pass retries locally */}
    const after=store.db.prepare('SELECT status,receipt FROM commands WHERE id=?').get(row.id);
    const persisted=after?.receipt?JSON.parse(after.receipt):null;
    const resolved=after?.status===value.status&&(persisted?.message_id||null)===(value.message_id||null);
    if(resolved)store.trace(row.scope,row.event_id,{type:'send_outcome_resolved',command_id:row.id,status:value.status,code:value.code||null,message_id:persisted?.message_id||null,resent:false});
    return resolved;
  }});
  async function receipt(id,value,{converge=false}={}){
    const source=store.db.prepare('SELECT * FROM commands WHERE id=?').get(id);
    let recorded;
    if(source?.type==='reprice'&&JSON.parse(source.body).identity?.platform==='xianyu'){
      store.db.exec('BEGIN IMMEDIATE');
      try{
        recorded=receiptEffects.record(id,value,{converge});
        repriceReview.queue(source,JSON.parse(source.body),recorded.result);
        store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}
    }else recorded=receiptEffects.record(id,value,{converge});
    const {channel,result}=recorded;
    sendOutcomeReview.record(store.db.prepare('SELECT * FROM commands WHERE id=?').get(id));
    if(channel)await receiptEffects.applyOne(id);
    else await applyReceiptEffects(store.db.prepare('SELECT * FROM commands WHERE id=?').get(id),result);
    return result;
  }
  const channelOrders=createChannelOrders({store,business,queue:(...args)=>fulfillment.queueChannel(...args),observeCheckout:reviewShortPddOrder});
  manualPaid=createManualPaidHandoff({store,queue:(identity,id,cfg)=>fulfillment.queue(identity,id,cfg),configuration:identity=>business(identity,'config',{}),
    refreshOrder:async(identity,id)=>{if(identity.platform==='xianyu')await readOrder(identity,id,{record:false});else manualPaid.read(identity,id);},
    refreshHistory:async identity=>{
      const scope=scopeKey(identity),state=store.session(scope)?.state;
      if(!state)throw Error('MANUAL_PAID_SESSION_REQUIRED');
      const row=store.db.prepare("SELECT * FROM events WHERE scope=? AND json_extract(body,'$.message.conversation') IS NOT NULL ORDER BY rowid DESC LIMIT 1").get(scope);
      const last=store.db.prepare('SELECT * FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
      if(identity.platform!=='xianyu'&&!row)throw Error('MANUAL_PAID_HISTORY_REQUIRED');
      const source=identity.platform==='xianyu'?{id:JSON.parse(last.body).message.id}:JSON.parse(row.body).message;
      await observeChat(identity,source,state,await business(identity,'config',{}),last);
      const current=store.session(scope)?.state,task=current?.task_id;
      if(!task||store.session(scope)?.human)throw Error('MANUAL_PAID_CONTEXT_CHANGED');
      const images=(current.conversation_observation?.messages||[]).filter(m=>m.sender==='human_or_other'&&m.direction==='outbound'&&m.type==='image'&&m.images?.length===1).slice(-3);
      for(const row of images){
        const url=row.images[0];
        if(current.manual_paid_image_reviews?.some(p=>p.task_id===task&&p.message_id===row.message_id&&p.image_url===url))continue;
        const content=await imageContent(url,imageFetcher,identity.platform),image=content.image_url.url;
        const latest=store.session(scope)?.state;
        if(store.session(scope)?.human||latest?.task_id!==task||!latest.conversation_observation?.messages.some(m=>m.message_id===row.message_id&&m.images?.[0]===url))throw Error('MANUAL_PAID_CONTEXT_CHANGED');
        const payload=image.startsWith('data:')?Buffer.from(image.slice(image.indexOf(',')+1),'base64'):Buffer.from(image);
        const imageHash=createHash('sha256').update(payload).digest('hex'),guide=imageHash===checkoutGuideHash;
        const review={task_id:task,message_id:row.message_id,image_url:url,image_sha256:imageHash,source:'official_image_read',kind:guide?'checkout_guide':'unresolved',status:guide?'verified':'needs_review'};
        latest.manual_paid_image_reviews=[...(latest.manual_paid_image_reviews||[]).filter(p=>p.message_id!==row.message_id),review].slice(-6);store.save(scope,latest);
      }

    },
    quote:async(identity,{request,scene})=>{
      const scope=scopeKey(identity),state=store.session(scope)?.state;
      const reference=store.reference(scope,'shows',{cinema_id:scene.cinema_id,cinema_name:scene.cinema_name,row:{showId:scene.showtime_id,movieId:scene.movie_id,movieName:scene.movie_name,startTime:new Date(scene.start_time_ms).toISOString(),hallName:scene.hall_name}});
      return liangpiao(identity,{action:'quote',reference},{...state,request},await business(identity,'config',{}));
    }});
  reconcileSavedPddShipments(store);
  const channels=createChannelApi({store,env,authorize:id=>guardedHandle('/internal/agent/authorize',{id}),receipt,orders:channelOrders,taobao,manualOrders,pddObservation,observeOfficialPayment:recordManualOfficial,
    // A refused send whose side effect may exist is handed to the ONE unknown
    // outcome review entry (Agent A's send-outcome-review), never resent here.
    onUnknownOutcome:id=>{try{sendOutcomeReview.record(store.db.prepare('SELECT * FROM commands WHERE id=?').get(id));}catch{/* the durable review sweep retries it */}}});
  async function handle(path,body){
    if(path.startsWith('/internal/agent/channel-')||path.startsWith('/internal/agent/taobao-'))return channels.handle(path,body);
    if(path==='/internal/agent/prompt'){
      checkIdentity(body.identity);const cfg=resolveAgentConfig(await business(body.identity,'config',{}),env);
      return {ok:true,prompt:buildCustomerPolicy(null,{...cfg,channel_platform:body.identity.platform,knowledge:JSON.stringify(cfg.knowledge||{})}),source:'current_runtime_saved_config',includes_live_context:false};
    }
    if(path==='/internal/agent/model-test'){
      checkIdentity(body.identity);
      const config=resolveAgentConfig(await business(body.identity,'model_preview',body.args||{}),env);
      if(!config.api_key)return {ok:false,error:'MODEL_KEY_REQUIRED',message:'请先配置模型密钥'};
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
      try{
        const response=await modelFetcher(config.endpoint,{method:'POST',headers:{Authorization:'Bearer '+config.api_key,'Content-Type':'application/json'},body:JSON.stringify({model:config.model,messages:[{role:'user',content:'Reply OK.'}],stream:false,max_tokens:16}),signal:controller.signal});
        if(!response.ok){const status=response.status;await response.body?.cancel();return {ok:false,error:status===402?'MODEL_BALANCE':'MODEL_TEST_FAILED',http_status:status,message:status===402?'模型账号余额不足，请充值后重试':'连接未通过，请检查服务地址、模型名称和密钥'};}
        const reader=response.body?.getReader();if(!reader)throw Error('EMPTY_MODEL_RESPONSE');
        const chunks=[];let size=0;
        while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>65536){await reader.cancel();throw Error('MODEL_RESPONSE_TOO_LARGE');}chunks.push(value);}
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!Array.isArray(data.choices)||!data.choices.length)throw Error('INVALID_MODEL_RESPONSE');
        return {ok:true,message:'连接测试通过；测试未保存配置，未发送买家消息'};
      }catch{return {ok:false,error:'MODEL_TEST_FAILED',message:'连接测试失败或超时，请检查配置'};}finally{clearTimeout(timer);}
    }
    if(path==='/internal/agent/human-pause'){
      // History lookup can overlap a new buyer request or permission change.
      // Reuse all existing send checks before applying this additional delay.
      const latest=await guardedHandle('/internal/agent/authorize',{id:body.id});
      if(latest.allowed!==true)return {allowed:false};
      const pause=await humanPause.check(body);
      if(pause.allowed!==true)return pause;
      const final=await guardedHandle('/internal/agent/authorize',{id:body.id});
      return final.allowed===true?pause:{allowed:false};
    }
    if(path==='/internal/agent/settings'){
      checkIdentity(body.identity);if(!['read','save'].includes(body.action))throw Error('SETTINGS_ACTION_INVALID');
      if(body.action==='save'&&freshOnlyShop(body.identity)&&(body.args?.changes?.features?.ticket_release?.mode==='自动'||body.args?.changes?.features?.order_ship?.auto_ship===true)){
        const current=await business(body.identity,'settings_read',{});
        if(current.revision!==body.args?.revision)return {ok:false,error:'SETTINGS_CONFLICT'};
        if(current.values?.features?.ticket_release?.mode!=='自动'||current.values?.features?.order_ship?.auto_ship!==true||!store.db.prepare('SELECT 1 FROM fulfillment_activation WHERE shop=?').get(JSON.stringify([body.identity.platform,body.identity.tenant_id,body.identity.shop_id])))activateFreshFulfillment(store,body.identity);
      }
      const result=await business(body.identity,'settings_'+body.action,body.args||{});
      if(result.ok!==false&&body.action==='save'&&Object.hasOwn(body.args?.changes?.reception||{},'human_pause_seconds'))humanPause.reset(body.identity);
      return result.ok===false?result:{...result,effective:publicEffectiveSettings(result,env)};
    }
    if(path==='/internal/agent/pricing'){
      checkIdentity(body.identity);
      if(!['read','save','preview'].includes(body.action))throw Error('PRICING_ACTION_INVALID');
      return business(body.identity,'pricing_'+body.action,body.args||{});
    }
    if(path==='/internal/agent/issuance')return issuance.handle(body);
    if(path==='/internal/agent/manual-order-observation'){
      const facts=xianyuObservation(body);checkIdentity(facts.identity);
      const result=manualOrders.observe(facts);
      recordManualOfficial(facts.identity,{raw:body.facts,observed_at:body.facts.observedAt});
      return result;
    }
    if(path==='/internal/agent/order-owner'){
      return {owned:!!ownership.owner(body)};
    }
    if(path==='/internal/agent/orders/ship-resolution')return virtualShipment(body);
    if(path==='/internal/agent/order-events')return ownership.observe(body);
    if(path==='/internal/agent/order-readback'){
      if(busy||activeScopes.has(checkIdentity(body.identity)))return {accepted:false,reason:'CONVERSATION_BUSY'};
      busy=true;try{
        const scope=checkIdentity(body.identity),saved=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,body.order_id);
        if(!saved||!sameOrderIdentity(JSON.parse(saved.body).identity,body.identity))throw Error('ORDER_READBACK_SCOPE_REQUIRED');
        if(body.command_id||body.command_sha256){
          if(typeof body.command_id!=='string'||!body.command_id||typeof body.command_sha256!=='string'||!/^[a-f0-9]{64}$/.test(body.command_sha256))throw Error('ORDER_READBACK_COMMAND_REQUIRED');
          if(!unknownRepriceRows(store,scope,body.order_id,body.identity).some(p=>p.row.id===body.command_id&&p.sha256===body.command_sha256))throw Error('ORDER_READBACK_COMMAND_CHANGED');
        }
        const facts=await readOrder(body.identity,body.order_id,{record:false});
        if(body.command_id&&!unknownRepriceRows(store,scope,body.order_id,body.identity).some(p=>p.row.id===body.command_id&&p.sha256===body.command_sha256))throw Error('ORDER_READBACK_COMMAND_CHANGED');
        store.observeOrder(scope,facts);
        return {accepted:true,order_id:facts.order_id,platform_status:facts.status,amount_cents:facts.amount_cents,observed_at:facts.observed_at,completion:completedObservation(store,scope,facts.order_id),transactions_authorized:false};
      }finally{busy=false;}
    }
    if(path==='/internal/agent/order-refresh'){
      // 只读复核订单状态；不直接发布账本，只把该会话标记为待发布，由既有发布循环处理。
      const shop=body.shop||{},orderId=body.order_id;
      if(typeof orderId!=='string'||!/^\d{1,64}$/.test(orderId))throw Error('ORDER_REFRESH_ID_INVALID');
      const rows=store.db.prepare("SELECT body FROM order_facts WHERE order_id=? AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.identity.platform')=?").all(orderId,String(shop.tenant_id||''),String(shop.shop_id||''),String(shop.platform||''));
      if(rows.length!==1)return {accepted:false,reason:'ORDER_REFRESH_NOT_FOUND'};
      const saved=JSON.parse(rows[0].body),identity=saved.identity,scope=checkIdentity(identity);
      if(busy||activeScopes.has(scope))return {accepted:false,reason:'CONVERSATION_BUSY'};
      busy=true;try{
        const r=await internalCall(plugin,'/internal/orders/read',{tenant_id:identity.tenant_id,account_unb:identity.shop_id,buyer_id:identity.buyer_id,order_id:orderId});
        if(String(r.orderId)!==orderId||String(r.accountUnb)!==String(identity.shop_id))throw Error('ORDER_REFRESH_IDENTITY_MISMATCH');
        const status=Number(r.orderStatus),payment=Number(r.payment);
        if(!Number.isInteger(status)||!Number.isFinite(payment))throw Error('ORDER_REFRESH_FACTS_INVALID');
        const facts={...saved,status,status_text:typeof r.orderStatusText==='string'?r.orderStatusText:saved.status_text,amount_cents:payment,unpaid:status===1&&!r.payTime,paid:[2,3,4].includes(status),observed_at:new Date().toISOString()};
        store.observeOrder(scope,facts);
        store.db.prepare('UPDATE ledger_sync SET generation=generation+1 WHERE scope=?').run(scope);
        return {accepted:true,order_id:orderId,platform_status:status,status_text:facts.status_text,amount_cents:payment};
      }finally{busy=false;}
    }
    if(path==='/internal/agent/order-quotes'){
      // 只读：按会话返回运行时里的有效报价，供控制台在账本缺报价时兜底选择。
      const identity=checkIdentity(body.identity),scope=scopeKey(identity);
      const state=store.session(scope)?.state||{};
      const quotes=(state.offers||[]).filter(o=>o&&o.status&&!['cancelled','failed'].includes(o.status)).map(o=>{
        const op=(o.options||[])[0]||{};
        return {quote_id:o.offer_id,buyer_id:identity.buyer_id,shop_id:identity.shop_id,platform:identity.platform,
          provider:o.provider||'',cinema:o.show?.cinema_name||'',movie:o.show?.film_name||'',
          show:Number.isFinite(o.show?.start_time_ms)?new Date(o.show.start_time_ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'',
          seats:Array.isArray(op.names)?op.names:[],quantity:op.quantity||0,
          total_sell_yuan:Number.isSafeInteger(op.total_price_cents)?op.total_price_cents/100:null,
          status:o.status,created_at:o.created_at||'',delivered_at:o.delivered_at||null};
      });
      return {quotes};
    }
    if(path==='/internal/agent/records'){checkIdentity(body.identity);
      const rows=await business(body.identity,body.shop_view===true?'ledger_shop_view':'ledger_view',body.shop_view===true?{view:body.view||null}:{});
      const attached=await attachRecordCosts(rows,body.identity);
      // 展示补全：未绑定报价的订单，用该会话已验证的需求补齐影片/影院/场次/座位。
      try{
        const list=attached?.orders;
        if(Array.isArray(list)&&list.length){
          const scopeByOrder=new Map(),stateByScope=new Map();
          for(const o of list){
            if(o?.cinema&&o?.movie&&o?.show)continue;
            const oid=typeof o?.order_id==='string'?o.order_id:null;if(!oid)continue;
            if(!scopeByOrder.has(oid)){
              const row=store.db.prepare('SELECT scope FROM order_facts WHERE order_id=? LIMIT 1').get(oid);
              scopeByOrder.set(oid,row?.scope||null);
            }
            const scope=scopeByOrder.get(oid);if(!scope)continue;
            if(!stateByScope.has(scope)){const s2=store.session(scope);stateByScope.set(scope,s2?.state||null);}
            const st=stateByScope.get(scope);if(!st)continue;
            const show=st.verified_show||{},req=st.request||{};
            o.cinema=o.cinema||show.cinema_name||req.cinema_name||'';
            o.movie=o.movie||show.film_name||req.movie||'';
            o.show=o.show||(show.start_time_ms?new Date(show.start_time_ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'')||req.time||'';
            o.hall=o.hall||show.hall_name||req.hall||'';
            if((!o.seats||!o.seats.length)&&Array.isArray(req.selected_seats)&&req.selected_seats.length)o.seats=[...req.selected_seats];
            if(!o.ticket_count&&Number.isInteger(req.quantity)&&req.quantity>0)o.ticket_count=req.quantity;
          }
        }
      }catch{}
      return attached;
    }
    if(path==='/internal/agent/records/cost'){checkIdentity(body.identity);return business(body.identity,body.shop_view===true?'operating_shop_cost':'operating_cost',body.args);}
    if(path==='/internal/agent/records/bind'){checkIdentity(body.identity);return business(body.identity,'manual_bind_quote',body.args);}
    if(path==='/internal/agent/operator-presentation-recovery'){
      const scope=checkIdentity(body.identity);
      if(busy||activeScopes.has(scope))return {accepted:false,reason:'CONVERSATION_BUSY'};
      if(typeof body.source_event_id!=='string'||typeof body.offer_id!=='string'||typeof body.request_id!=='string'||!/^[-a-zA-Z0-9_:]{1,180}$/.test(body.request_id)||!/^[a-f0-9]{64}$/.test(body.state_sha256||''))throw Error('PRESENTATION_REQUEST_INVALID');
      const ids=presentationRecoveryIds(scope,body.offer_id,body.source_event_id,body.request_id),existing=store.db.prepare('SELECT id,status FROM commands WHERE id IN (?,?)').all(...ids.keys);
      if(existing.length){if(existing.length!==2)throw Error('PRESENTATION_PARTIAL_QUEUE');return {accepted:true,duplicate:true,commands:existing};}
      activeScopes.add(scope);try{
        const saved=store.db.prepare('SELECT state FROM sessions WHERE scope=?').get(scope);
        if(!saved||createHash('sha256').update(saved.state).digest('hex')!==body.state_sha256)throw Error('PRESENTATION_STATE_CHANGED');
        const cfg=await business(body.identity,'config',{});if(!receptionAllowed(body.identity,cfg))throw Error('PRESENTATION_RECEPTION_PAUSED');
        const event=store.db.prepare('SELECT * FROM events WHERE id=? AND scope=?').get(body.source_event_id,scope);
        if(!event)throw Error('PRESENTATION_SOURCE_MISSING');
        const message=JSON.parse(event.body).message;
        await refreshPresentationHistory(body.identity,event,body.offer_id);
        const gateway=gatewayFactory();
        const recovered=await recoverPresentation({store,identity:body.identity,eventId:body.source_event_id,offerId:body.offer_id,readInventory:showtimeId=>gateway.read('/api/showtime/seats',{showtimeId})});
        const png=await business(body.identity,'rasterize',{svg:recovered.image.svg});
        await refreshPresentationHistory(body.identity,event,body.offer_id);
        return queueRecoveredPresentation(store,body.identity,recovered,png.png,body.request_id);
      }finally{activeScopes.delete(scope);}
    }
    if(path==='/internal/agent/operator-existing-procurement'){
      const identity=body.identity,scope=checkIdentity(identity);
      if(identity.platform!=='xianyu'||!/^\d{1,64}$/.test(body.order_id||'')||!/^LP[A-Za-z0-9]{1,80}$/.test(body.supplier_order_id||'')||!/^[-A-Za-z0-9_]{8,80}$/.test(body.request_id||''))throw Error('EXISTING_PROCUREMENT_INPUT_INVALID');
      const facts=await readOrder(identity,body.order_id);if(!facts.paid||![3,4].includes(facts.status)||facts.after_sale_pending)throw Error('COMPLETED_ORDER_REQUIRED');
      const supplier=await business(identity,'lp_existing_read',{supplier_order_id:body.supplier_order_id});
      const fresh=await readOrder(identity,body.order_id),row=store.db.prepare('SELECT state FROM sessions WHERE scope=?').get(scope);
      const result=reconcileCompletedOrder(store,{identity,facts:fresh,offer_id:body.offer_id,option:body.option,source_message_id:body.source_message_id,expected_state:row?.state,existing_supplier:supplier});
      store.trace(scope,'operator-existing:'+body.request_id,{type:'operator_existing_procurement_reconciled',order_id:body.order_id,supplier_order_id:body.supplier_order_id,request_id:body.request_id,purchase_executed:false});return result;
    }
    if(path==='/internal/agent/payment-events'){
      // The payment poller must not mutate an in-flight conversation snapshot.
      // Its durable outbox retries this read-only continuation after the turn.
      if(busy)return {accepted:false,reason:'PAYMENT_TURN_BUSY'};
      busy=true;try{
      if(!xianyuShopAllowed({platform:'xianyu',tenant_id:body.tenant_id,shop_id:body.shop_id}))return {accepted:true,ignored:true};
      if(typeof body.event_id!=='string'||!body.event_id||body.event_id.length>200||typeof body.order_id!=='string'||!/^\d{1,64}$/.test(body.order_id))throw Error('PAYMENT_EVENT_INVALID');
      const linked=store.db.prepare("SELECT c.* FROM commands c JOIN order_links l ON l.scope=c.scope AND l.operation_id=c.id WHERE l.order_id=? AND json_extract(c.body,'$.identity.tenant_id')=? AND json_extract(c.body,'$.identity.shop_id')=?").get(body.order_id,body.tenant_id,body.shop_id);
      const command=linked||store.db.prepare("SELECT * FROM commands WHERE type='reprice' AND json_extract(body,'$.order_id')=? AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.provider') IN ('wanda','liangpiao') ORDER BY rowid DESC LIMIT 1").get(body.order_id,body.tenant_id,body.shop_id);
      if(command&&activeScopes.has(command.scope))return {accepted:false,reason:'PAYMENT_TURN_BUSY'};
      if(!command){
        const matches=store.db.prepare("SELECT body FROM order_facts WHERE order_id=? AND json_extract(body,'$.identity.tenant_id')=? AND json_extract(body,'$.identity.shop_id')=? AND json_extract(body,'$.identity.platform')='xianyu'").all(body.order_id,body.tenant_id,body.shop_id);
        if(matches.length!==1)return {accepted:false,reason:'PAYMENT_CONTEXT_NOT_READY'};
        if(activeScopes.has(scopeKey(JSON.parse(matches[0].body).identity)))return {accepted:false,reason:'PAYMENT_TURN_BUSY'};
        const identity=JSON.parse(matches[0].body).identity,scope=checkIdentity(identity),facts=await readOrder(identity,body.order_id),session=store.session(scope),state=session?.state,cfg=await business(identity,'config',{});
        if([3,4,5,6].includes(facts.status))return {accepted:true,ignored:true,reason:'PAYMENT_ORDER_ALREADY_FULFILLED_OR_CLOSED'};
        if(!state||session.human||!receptionAllowed(identity,cfg))return {accepted:false,reason:'PAYMENT_RECEPTION_PAUSED'};
        const event={scope,id:'paid-contract-observation:'+body.event_id,created:Date.now()};
        await observeChat(identity,{id:event.id,order_id:body.order_id},state,cfg,event);
        if(paymentConversationBusy(scope))return {accepted:false,reason:'PAYMENT_TURN_BUSY'};
        const latest=store.session(scope).state,selection=paidOffer(latest,identity,facts);
        if(!selection)return {accepted:false,reason:'PAYMENT_QUOTE_ASSOCIATION_REQUIRED'};
        const operation=bindPaidOffer(store,identity,facts,selection,event.id);
        store.trace(scope,event.id,{type:'paid_contract_bound',order_id:body.order_id,operation_id:operation,price_change_executed:false});
        return store.accept(identity,{id:'platform-paid:'+body.event_id,kind:'order_paid',origin:'verified_payment_observation',order_id:body.order_id,reprice_id:operation});
      }
      const frozen=JSON.parse(command.body);checkIdentity(frozen.identity);
      // Do not acknowledge a durable paid callback while the official mirror
      // still reports unpaid. Its original outbox owns the deferred retry.
      let confirmed;
      try{confirmed=await readOrder(frozen.identity,body.order_id,{record:false,chatObservation:true});}
      catch(error){return {accepted:false,reason:paymentReadRateLimited(error)?'PAYMENT_STATE_RATE_LIMITED':'PAYMENT_STATE_READ_UNAVAILABLE'};}
      const observedAt=Date.parse(confirmed.observed_at),paidAt=Date.parse(confirmed.paid_at),age=Date.now()-observedAt;
      if(confirmed.buyer_verified!==true||!Number.isFinite(age)||age< -2000||age>30000)return {accepted:false,reason:'PAYMENT_STATE_NOT_FRESH'};
      if(confirmed.after_sale_pending||[3,4,5,6].includes(confirmed.status)){store.observeOrder(command.scope,confirmed);return {accepted:true,ignored:true,reason:'PAYMENT_ORDER_ALREADY_FULFILLED_OR_CLOSED'};}
      if(confirmed.status!==2||confirmed.paid!==true||confirmed.unpaid===true||!Number.isFinite(paidAt)||paidAt<=0||paidAt>observedAt+2000||paidAt>Date.now()+2000||confirmed.amount_cents<=0||confirmed.amount_cents!==frozen.target_amount_cents)return {accepted:false,reason:'PAYMENT_STATE_NOT_READY'};
      if(paymentConversationBusy(command.scope))return {accepted:false,reason:'PAYMENT_TURN_BUSY'};
      return store.accept(frozen.identity,{id:'platform-paid:'+body.event_id,kind:'order_paid',order_id:body.order_id,reprice_id:command.id});
      }finally{busy=false;}
    }
    if(path==='/internal/agent/xianyu-policy'){
      if(!xianyuShopAllowed({platform:'xianyu',tenant_id:body.tenant_id,shop_id:body.shop_id}))throw Error('TRIAL_SCOPE_REJECTED');
      const cfg=await business({...trialIdentity,shop_id:body.shop_id,chat_id:'0'},'config',{});
      return {platform:'xianyu',tenant_id:body.tenant_id,shop_id:body.shop_id,buyers:cfg.channel_allowed_buyers||[trialIdentity.buyer_id]};
    }
    if(path==='/internal/agent/operator-order-continuation'){
      if(busy||activeScopes.size)throw Error('ORDER_CONTINUATION_BUSY');
      const scope=checkIdentity(body.identity);
      if(body.identity.platform!=='xianyu'||!/^[-A-Za-z0-9_]{8,80}$/.test(body.request_id||'')||!/^\d{1,64}$/.test(body.order_id||''))throw Error('ORDER_CONTINUATION_INVALID');
      const id=scope+':operator-order-'+body.request_id;
      const prior=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(id,scope);
      if(prior){const saved=JSON.parse(prior.body).message.operator_order_continuation;if(saved?.source_event_id!==body.source_event_id||saved.order_id!==body.order_id||saved.state_sha256!==body.state_sha256)throw Error('ORDER_CONTINUATION_CONFLICT');return {accepted:true,duplicate:true,event_id:id};}
      const session=store.session(scope),raw=store.db.prepare('SELECT state FROM sessions WHERE scope=?').get(scope)?.state;
      const source=store.db.prepare('SELECT body,status FROM events WHERE id=? AND scope=?').get(body.source_event_id,scope);
      const latest=store.db.prepare('SELECT id FROM events WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
      if(!session?.state||session.human||createHash('sha256').update(raw||'').digest('hex')!==body.state_sha256||latest?.id!==body.source_event_id||source?.status!=='completed'
        ||session.state.task_id!==body.task_id||session.state.bound_order?.order_id!==body.order_id||terminalRecord(store,body.identity,body.order_id))throw Error('ORDER_CONTINUATION_CONTEXT_CHANGED');
      const original=JSON.parse(source.body);
      if(original.message.origin||JSON.stringify(original.identity)!==JSON.stringify(body.identity))throw Error('ORDER_CONTINUATION_SOURCE_INVALID');
      if(store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running','processing','payment_waiting')").get(scope)
        ||store.db.prepare("SELECT 1 FROM commands WHERE scope=? AND type='reprice' AND json_extract(body,'$.order_id')=? AND status IN ('pending','running','unknown')").get(scope,body.order_id))throw Error('ORDER_CONTINUATION_UNRESOLVED');
      const message={id:'operator-order-'+body.request_id,origin:'operator_order_continuation',order_id:body.order_id,
        text:'[店家授权接续已提交的待付款订单；不是买家新消息] '+original.message.text,
        operator_order_continuation:{source_event_id:body.source_event_id,source_message_id:original.message.id,state_sha256:body.state_sha256,task_id:body.task_id,order_id:body.order_id}};
      const accepted=store.accept(body.identity,message);
      store.trace(scope,accepted.id,{type:'operator_order_continuation_requested',source_event_id:body.source_event_id,order_id:body.order_id,purchase_authorized:false});
      return {...accepted,event_id:accepted.id};
    }
    if(path==='/internal/agent/operator-requote'){
      if(busy||activeScopes.size)throw Error('OPERATOR_REQUOTE_BUSY');
      if(body.identity?.platform!=='xianyu'||!/^[-A-Za-z0-9_]{8,80}$/.test(body.request_id||'')||!/^\d{1,40}$/.test(body.showtime_id||'')||!Array.isArray(body.selected_seats))throw Error('OPERATOR_REQUOTE_INVALID');
      const scope=checkIdentity(body.identity),id=scope+':operator-requote-'+body.request_id,old=store.db.prepare('SELECT id,status,body FROM events WHERE id=? AND scope=?').get(id,scope);if(old){const saved=JSON.parse(old.body).message.operator_requote;if(!saved||saved.source_event_id!==body.source_event_id||saved.state_sha256!==body.state_sha256||saved.task_id!==body.task_id||saved.showtime_id!==body.showtime_id||JSON.stringify(saved.selected_seats)!==JSON.stringify(body.selected_seats))throw Error('OPERATOR_REQUOTE_REQUEST_CONFLICT');return {accepted:true,duplicate:true,event_id:old.id,status:old.status};}
      const checked=operatorRequoteSafe(body.identity,body.source_event_id,body.state_sha256,body.task_id);
      if(JSON.stringify(body.selected_seats)!==JSON.stringify(checked.state.request.selected_seats)||store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running','payment_waiting') LIMIT 1").get(scope))throw Error('OPERATOR_REQUOTE_CONTEXT_CHANGED');
      const message={id:'operator-requote-'+body.request_id,origin:'operator_requote',text:'[店家授权重新核价原咨询；不是买家新消息或购买确认] '+checked.state.request.city_name+' '+checked.state.request.cinema_name+' '+checked.state.request.movie+' '+checked.state.request.date+' '+checked.state.request.time+' '+body.selected_seats.join('、'),operator_requote:{source_event_id:body.source_event_id,state_sha256:body.state_sha256,task_id:body.task_id,showtime_id:body.showtime_id,selected_seats:body.selected_seats}};
      const accepted=store.accept(body.identity,message);store.trace(scope,accepted.id,{type:'operator_requote_requested',source_event_id:body.source_event_id,task_id:body.task_id,transactions_authorized:false});return {...accepted,event_id:accepted.id};
    }
    if(path==='/internal/agent/events'){
      if(['operator_requote','operator_order_continuation'].includes(body.message?.origin))throw Error('OPERATOR_REQUOTE_DEDICATED_ROUTE_REQUIRED');
      checkIdentity(body.identity);
      const eventsEntryAt=Date.now();let ingressConfigMs=null;
      const expired=()=>messageIngressExpired(body);
      if(expired())return {accepted:true,ignored:true,owned:true,reason:'IM_INGRESS_EXPIRED'};
      if(body.identity.platform==='xianyu'&&body.message.kind!=='order_paid'){
        const cfgStarted=Date.now();
        const cfg=await business(body.identity,'config',{});ingressConfigMs=Date.now()-cfgStarted;
        if(!receptionAllowed(body.identity,cfg)){
          const buyers=cfg.channel_allowed_buyers||[trialIdentity.buyer_id];
          return {accepted:true,ignored:true,owned:buyers.includes('*')||buyers.includes(body.identity.buyer_id)};
        }
      }
      if(expired())return {accepted:true,ignored:true,owned:true,reason:'IM_INGRESS_EXPIRED'};
      const notice=platformNotice(body.identity,body.message);
      if(notice)return {accepted:true,ignored:true,owned:true,reason:notice};
      // A replay of a pre-upgrade message may now contain additive product
      // metadata. Keep its original immutable event; never backfill or replay it.
      if(body.message.product_context){
        const scope=scopeKey(body.identity),prior=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(scope+':'+body.message.id,scope);
        if(prior){const original=JSON.parse(prior.body).message,{product_context,...legacy}=body.message;
          if(!original.product_context&&JSON.stringify(original)===JSON.stringify(legacy))return store.accept(body.identity,legacy,body.ingress?{receivedAt:Math.min(body.ingress.source_ts,body.ingress.received_at,Date.now())}:{});
        }
      }
      const accepted=store.accept(body.identity,body.message,body.ingress?{receivedAt:Math.min(body.ingress.source_ts,body.ingress.received_at,Date.now())}:{});
      if(!accepted.duplicate)try{queueBusyAck(body.identity,body.message,accepted.id);}catch{/* The queued message is still processed normally. */}
      try{store.trace(scopeKey(body.identity),accepted.id,{type:'ingress_accept',config_ms:ingressConfigMs,accept_ms:Date.now()-eventsEntryAt,plugin_lag_ms:body.ingress?Math.max(0,body.ingress.received_at-body.ingress.source_ts):null});}catch{}
      return accepted;
    }
    if(path==='/internal/agent/claim'){
      // Retire over-age commands before a fresh claim can renew their window.
      sweepCommandLifetimes({store});
      const command=store.claim();if(command){const prepared=pairedImagePreparation(store,command);if(prepared)command.prepared_image=prepared;}return {command,...(!command?pollHint(store):{})};
    }
    if(path==='/internal/agent/reprice-attempt'){
      const row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);
      if(!row||row.type!=='reprice'||row.status!=='running')return {recorded:false};
      const command=JSON.parse(row.body);
      if(command.identity?.platform!=='xianyu'||command.order_id!==body.order_id||command.target_amount_cents!==body.target_amount_cents)return {recorded:false};
      const auth=await guardedHandle('/internal/agent/authorize',{id:body.id});
      if(auth.allowed!==true||auth.target_amount_cents!==body.target_amount_cents)return {recorded:false};
      // No awaits between final local state check and durable unique insertion.
      if(store.db.prepare('SELECT status FROM commands WHERE id=?').get(body.id)?.status!=='running')return {recorded:false};
      const inserted=store.db.prepare('INSERT OR IGNORE INTO xianyu_reprice_attempts VALUES(?,?,?,?,?)').run(body.id,row.scope,body.order_id,body.target_amount_cents,Date.now());
      if(inserted.changes)store.trace(row.scope,row.event_id,{type:'reprice_attempt_recorded',command_id:body.id,order_id:body.order_id,stage:'attempt_record'});
      return {recorded:inserted.changes===1};
    }
    if(path==='/internal/agent/authorize'){
      let row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);
      if(!row||row.status!=='running')return {allowed:false};
      if(row.type==='text'&&retiredHumanClosingReply(JSON.parse(row.body).text))return {allowed:false,code:'GENERIC_CLOSING_DISABLED'};
      {
        const c=JSON.parse(row.body),state=store.session(row.scope)?.state,source=store.db.prepare('SELECT created FROM events WHERE id=?').get(row.event_id);
        const boundary=manualTermsCommand(c,row.type,{state,identity:c.identity})&&humanTermsBoundary(state,c.identity);
        if(boundary){
          // A queued command may be the first reader of newly recognized human
          // confirmation. Keep the proof after the history freshness window.
          if(state.manual_terms_boundary?.message_id!==boundary.message_id){state.manual_terms_boundary=boundary;store.save(row.scope,state);}
          return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};
        }
        if(manualReplySuperseded(state,c.identity,c,row.type,source?.created??row.created))return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};
      }
      if(['text','image','goods_card'].includes(row.type)){
        const source=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
        if(source){const event=JSON.parse(source.body);if(platformNotice(event.identity,event.message))return {allowed:false};}
      }
      if(row.type==='reprice'&&env.AGENT_REPRICE_ENABLED!=='true')return {allowed:false};
      const safety=JSON.parse(row.body),observed=safety.order_id&&manualOrders.get(safety.identity,safety.order_id);
      if(safety.notice_kind==='purchase_paid_terms')return {allowed:false};
      if(['reprice','ship','refund_agree','refund_refuse'].includes(row.type)&&observed&&(observed.after_sale_pending||[3,4,5,6].includes(observed.status)))return {allowed:false};
      if(store.session(row.scope)?.human&&!store.handoffNoticeAllowed(row.scope,row.id))return {allowed:false,code:'HUMAN_TAKEOVER'};
      const settingsSnapshot=await business(JSON.parse(row.body).identity,'settings_read',{}),currentConfig=settingsSnapshot.values||settingsSnapshot;
      row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);if(!row||row.status!=='running')return {allowed:false};
      if(!receptionAllowed(JSON.parse(row.body).identity,{...currentConfig,...currentConfig.features,channel_allowed_buyers:settingsSnapshot.channel_allowed_buyers}))return {allowed:false,code:'RECEPTION_DISABLED'};
      const pending=JSON.parse(row.body);
      if(pending.presentation_only&&(!['text','image'].includes(row.type)||!Number.isFinite(Date.parse(pending.presentation_inventory_expires_at))||Date.parse(pending.presentation_inventory_expires_at)<=Date.now()))return {allowed:false};
      if(pending.order_id&&terminalRecord(store,pending.identity,pending.order_id)&&['reprice','ship','goods_card'].includes(row.type))return {allowed:false};
      if(pending.notice_kind==='pdd_wanda_ticket_sent')return {allowed:env.AGENT_ISSUANCE_DELIVERY_ENABLED==='true'&&authorizePddWandaNotice(store,row,pending)};
      const sourceEvent=store.db.prepare('SELECT body FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
      const sourceAge=store.db.prepare('SELECT created FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
      if(backlogReplyHeld({...pending,type:row.type},sourceAge))return {allowed:false};
      const sourceMessage=sourceEvent?JSON.parse(sourceEvent.body).message:null;
      if(staleInquiryReply(store,row))return {allowed:false,code:'INQUIRY_REPLY_SUPERSEDED'};
      if(row.type==='text'&&pending.identity.platform==='pinduoduo'&&pending.text===PDD_PAYMENT_FOUND_TEXT){
        const state=store.session(row.scope)?.state||{};
        const paidOrder=pddPaidConversationOrder(pending.identity,state,sourceMessage||{});
        if(!paidOrder||pending.payment_notice_order_id&&paidOrder.order_id!==pending.payment_notice_order_id||
          pddDeliveredTicket(store,row.scope,paidOrder))return {allowed:false};
      }
      if(row.type==='text'&&sourceMessage&&pending.task_id===store.session(row.scope)?.state?.task_id&&!pending.notice_kind&&(!pending.reply_kind||pending.reply_kind==='consultation')&&deliveryContext(store.session(row.scope)?.state||{},sourceMessage)?.shipped&&pendingTicketClaim(pending.text))return {allowed:false};
      if(pending.notice_kind==='greeting'&&!greetings.authorize({...pending,id:row.id},currentConfig))return {allowed:false};
      if(pending.identity.platform==='xianyu'&&currentConfig.features?.blacklist?.reply?.trim()&&(!['blacklist','wanda_paid','liangpiao_paid','issuance','ticket_code_lookup'].includes(pending.notice_kind)||!!pending.lp_job_id)){
        const result=await internalCall(plugin,'/internal/blacklist/query',{tenant_id:pending.identity.tenant_id,peer_unb:pending.identity.buyer_id},secret);
        if(result?.ok!==true||result.blacklisted!==false)return {allowed:false};
        row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);if(row?.status!=='running')return {allowed:false};
      }
      if(pending.notice_kind==='purchase_terms')return {allowed:await purchasePaidNotices.authorize({...pending,id:row.id,scope:row.scope})&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running'&&!store.session(row.scope)?.human};
      if(['feature_reminder','second_quote'].includes(pending.notice_kind)){
        const command={...pending,id:row.id},allowed=await reminders.authorize(command,{...currentConfig,...currentConfig.features,channel_allowed_buyers:settingsSnapshot.channel_allowed_buyers});
        const fresh=await business(pending.identity,'config',{}),latest={...(fresh.values||fresh),channel_allowed_buyers:fresh.channel_allowed_buyers};
        return {allowed:allowed&&reminders.current(command,latest)&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running'};
      }
      if(pending.resolution_id){
        const value=await resolution.authorization({...pending,id:row.id,type:row.type});
        return typeof value==='object'&&value!==null?value:{allowed:false};
      }
      if(['taobao_reprice_ready','taobao_payment_ready'].includes(pending.notice_kind))return {allowed:await taobaoPaymentNotice.authorize({...pending,id:row.id})&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running'};
      if(pending.notice_kind==='taobao_ticket_lookup')return {allowed:await taobaoTicketLookup.authorize({...pending,id:row.id})&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running'};
      if(['lp_ticket','lp_progress','lp_ready','lp_failed'].includes(pending.notice_kind))return {allowed:await fulfillment.authorize({...pending,id:row.id})&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running'};
      if(pending.notice_kind==='order_intercept')return {allowed:await intercept.authorize({...pending,id:row.id})&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running'};
      if(pending.notice_kind==='ticket_guide')return {allowed:await guide.authorize({...pending,id:row.id})};
      if(pending.notice_kind==='offshelf'&&!await offshelf.authorize({...pending,id:row.id}))return {allowed:false};
      if(row.type==='ship'){
        if(pending.identity.platform==='pinduoduo')try{shipping.manualFacts(pending)||readChannelOrder(store,pending.identity,pending.order_id);}catch(error){
          if(['PDD_ORDER_REFRESH_REQUIRED','PDD_ORDER_REFRESH_AFTER_MANUAL_REQUIRED'].includes(error.message))return {allowed:false,deferred:true,code:error.message};
          throw error;
        }
        let allowed;try{allowed=await shipping.authorize({...pending,id:row.id},{...currentConfig,liangpiao_auto_ship:settingsSnapshot.supplier_status?.liangpiao?.automatic_shipping_enabled??currentConfig.liangpiao_auto_ship});}catch(error){
          if(pending.identity.platform==='pinduoduo'&&['PDD_ORDER_REFRESH_REQUIRED','PDD_ORDER_REFRESH_AFTER_MANUAL_REQUIRED'].includes(error.message))return {allowed:false,deferred:true,code:error.message};
          throw error;
        }
        const fresh=await business(pending.identity,'config',{}),latest={...(fresh.values||fresh),channel_allowed_buyers:fresh.channel_allowed_buyers};
        if(pending.identity.platform==='pinduoduo')try{shipping.manualFacts(pending)||readChannelOrder(store,pending.identity,pending.order_id);}catch(error){
          if(['PDD_ORDER_REFRESH_REQUIRED','PDD_ORDER_REFRESH_AFTER_MANUAL_REQUIRED'].includes(error.message))return {allowed:false,deferred:true,code:error.message};
          throw error;
        }
        return {allowed:allowed&&latest.features?.order_ship?.auto_ship===true&&(!pending.lp_job_id||latest.liangpiao_auto_ship===true)&&receptionAllowed(pending.identity,latest)&&shipping.current({...pending,id:row.id},latest)&&!store.session(row.scope)?.human&&!afterSaleHeld(store,row.scope,pending.order_id)&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running',expected_amount_cents:pending.expected_amount_cents};
      }
      if(row.type==='text'&&pending.reply_kind==='card_terms'&&onQuoteCard(pending)){
        const state=store.session(row.scope)?.state,offer=state?.offers?.find(o=>o.offer_id===pending.offer_id);
        const cardRow=store.db.prepare('SELECT scope,event_id,type,status,body,receipt FROM commands WHERE id=?').get(pending.source_command_id);
        const card=cardRow&&JSON.parse(cardRow.body),ack=cardRow&&JSON.parse(cardRow.receipt||'{}');
        if(!cardRow||cardRow.scope!==row.scope||cardRow.event_id!==row.event_id||cardRow.type!=='goods_card'||cardRow.status!=='succeeded'||
          ack.status!=='succeeded'||!ack.message_id||!onQuoteCard(card)||!quoteCardOfferCurrent(card,state,offer)||offerExpired(offer)||
          pending.task_id!==state.task_id||pending.requirement_version!==state.requirement_version||pending.quote_id!==card.quote_id||
          pending.option!==card.option||pending.quote_card_offer_sha256!==card.quote_card_offer_sha256||pending.text!==cardCheckoutTerms(card))return {allowed:false,code:'CARD_TERMS_OBSOLETE'};
        const cardConfig=await business(card.identity,'config',{});
        const latest=store.db.prepare('SELECT * FROM commands WHERE id=?').get(row.id);
        const source=store.db.prepare('SELECT scope,event_id,type,status,body,receipt FROM commands WHERE id=?').get(pending.source_command_id);
        const fresh=store.session(row.scope),own=fresh?.state?.offers?.find(o=>o.offer_id===pending.offer_id);
        if(!latest||latest.status!=='running'||!['scope','event_id','type','body'].every(k=>latest[k]===row[k])||
          !source||!['scope','event_id','type','status','body','receipt'].every(k=>source[k]===cardRow[k])||fresh?.human||
          !quoteCardOfferCurrent(card,fresh?.state,own)||offerExpired(own)||pending.task_id!==fresh.state.task_id||
          !receptionAllowed(card.identity,cardConfig))return {allowed:false,code:'CARD_TERMS_OBSOLETE'};
        const option=own.options.find(o=>o.label===card.option),current=purchaseCard(card.identity,own,option,offerPurchaseProduct(own,cardConfig.channel_purchase));
        if(!current||current.blocked||current.product_version!==card.product_version||JSON.stringify(current.payload)!==JSON.stringify(card.payload))return {allowed:false,code:'CARD_TERMS_OBSOLETE'};
      }
      if(row.type==='goods_card'){
        const command=JSON.parse(row.body),state=store.session(row.scope)?.state,offer=state?.offers.find(o=>o.offer_id===command.offer_id),option=offer?.options?.find(o=>o.label===command.option);
        if(command.checkout_retry_attempt&&!verifiedCardRetry(store,row,command))return {allowed:false,code:'CARD_RETRY_EVIDENCE_INVALID'};
        if(!offer||!(offer.status==='delivered'||quoteCardOfferCurrent(command,state,offer))||offer.requirement_version!==state.requirement_version||offerExpired(offer))return {allowed:false};
        if(onQuoteCard(command)&&sourceAge?.created<startedAt)return {allowed:false,code:'PDD_CARD_PREVIOUS_RUN'};
        if(!onQuoteCard(command)&&offer.alternative_recommendation&&(state.confirmation?.offer_id!==offer.offer_id||state.confirmation.purchase_confirmed!==true))return {allowed:false};
        const cfg=await business(command.identity,'config',{}),current=purchaseCard(command.identity,offer,option,offerPurchaseProduct(offer,cfg.channel_purchase));
        if(!current||current.blocked||current.product_version!==command.product_version||JSON.stringify(current.payload)!==JSON.stringify(command.payload))return {allowed:false};
        if(onQuoteCard(command)){
          const latest=store.db.prepare('SELECT status,body FROM commands WHERE id=?').get(row.id),session=store.session(row.scope),fresh=session?.state;
          const own=fresh?.offers?.find(o=>o.offer_id===command.offer_id);
          if(!latest||latest.status!=='running'||latest.body!==row.body||session.human||!quoteCardOfferCurrent(command,fresh,own)||offerExpired(own))return {allowed:false,code:'STALE_DATA'};
          const freshOption=own.options.find(o=>o.label===command.option),freshCard=purchaseCard(command.identity,own,freshOption,offerPurchaseProduct(own,cfg.channel_purchase));
          if(!freshCard||freshCard.blocked||freshCard.product_version!==command.product_version||JSON.stringify(freshCard.payload)!==JSON.stringify(command.payload))return {allowed:false,code:'STALE_DATA'};
        }
      }
      if(row.type==='text'&&JSON.parse(row.body).reply_kind==='consultation'&&currentConfig.reply_stage?.enabled===true){
        const order=await currentStageOrder(JSON.parse(row.body).identity,store.session(row.scope)?.state?.bound_order?.order_id);
        row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);
        if(!row||row.status!=='running'||!consultationAllowed(order,currentConfig.reply_stage))return {allowed:false};
      }
      if(JSON.parse(row.body).notice_kind==='issuance'){
        const allowed=await issuance.authorize({...JSON.parse(row.body),id:row.id});
        const current=store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id);
        return {allowed:allowed&&current?.status==='running'};
      }
      if(row.type==='reprice'){
        if(env.AGENT_REPRICE_ENABLED!=='true'||currentConfig.permissions?.auto_reprice!==true)return {allowed:false};
        row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);
        if(!row||row.status!=='running'||env.AGENT_REPRICE_ENABLED!=='true')return {allowed:false};
      }
      if(['wanda_paid','liangpiao_paid'].includes(JSON.parse(row.body).notice_kind)){
        const notice=JSON.parse(row.body),facts=await readOrder(notice.identity,notice.order_id);
        if(facts.after_sale_pending||facts.status!==2||!facts.paid||facts.amount_cents!==notice.expected_amount_cents)return {allowed:false};
        row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);if(!row||row.status!=='running')return {allowed:false};
      }
      if(JSON.parse(row.body).notice_kind==='ticket_code_lookup'){
        const command=JSON.parse(row.body),saved=ticketEvidence(store,row.scope,command,{requireDelivery:!!command.lp_job_id});
        if(!saved||saved.image_data!==command.png||saved.platform_order_id!==command.order_id||saved.amount_cents!==command.expected_amount_cents||!await verifySupplierTicket(saved,business))return {allowed:false};
        const facts=await readOrder(command.identity,command.order_id);
        if(facts.after_sale_pending||!verifiedTicketPayment(facts,command.expected_amount_cents))return {allowed:false};
        const latest=await business(command.identity,'config',{});
        const finalEvidence=ticketEvidence(store,row.scope,command,{requireDelivery:!!command.lp_job_id});
        if(!receptionAllowed(command.identity,latest)||store.session(row.scope)?.human||!latest.features?.get_ticket_code?.keyword?.trim()||!finalEvidence||finalEvidence.image_data!==command.png||finalEvidence.platform_order_id!==command.order_id||finalEvidence.amount_cents!==command.expected_amount_cents)return {allowed:false};
        row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);if(row?.status!=='running')return {allowed:false};
      }
      const command=JSON.parse(row.body),session=store.session(row.scope),state=session?.state;
      // Checkpoint 2: re-verify right before the wire. A receipt that waited in
      // the queue behind the real reply, or that a human already answered, is
      // cancelled instead of being sent.
      if(command.reply_kind==='queued_ack'){
        const gate=queuedAckSendGate(store,row);
        if(!gate.allowed){cancelQueuedAck(store,row,gate);return {allowed:false,code:'NEWER_BUYER_MESSAGE'};}
      }
      if(command.reply_kind==='budget_fallback'){
        const gate=budgetFallbackGate(store,row);
        if(!gate.allowed){cancelBudgetFallback(store,row,gate);return {allowed:false,code:gate.code||'NEWER_BUYER_MESSAGE'};}
      }
      if(command.payment_warning){
        const snap=command.payment_warning;
        if(row.type!=='text'||!paymentWarningContextCurrent(snap,command.identity,state))return {allowed:false,code:'PAYMENT_WARNING_OBSOLETE'};
        let facts;try{facts=await readOrder(command.identity,snap.order_id,{record:false});}catch{return {allowed:false,code:'PAYMENT_WARNING_UNVERIFIED'};}
        const latest=store.db.prepare('SELECT * FROM commands WHERE id=?').get(row.id),live=store.session(row.scope);
        if(!latest||!['scope','event_id','type','body','status'].every(k=>latest[k]===row[k])||latest.status!=='running'||!live||live.human||!paymentWarningContextCurrent(snap,command.identity,live.state)||!paymentWarningStillCurrent(snap,command.identity,facts))return {allowed:false,code:'PAYMENT_WARNING_OBSOLETE'};
      }
       if(humanTermsBoundary(state,command.identity)&&manualTermsCommand(command,row.type,{state,identity:command.identity}))return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};
      if(command.checkout_guide){
        const source=store.db.prepare('SELECT rowid,created FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
        if(row.type!=='image'||!sourceMessage||!source||!authorizeCheckoutGuide(command,state,sourceMessage)||
          store.db.prepare('SELECT 1 FROM events WHERE scope=? AND (created>? OR (created=? AND rowid>?)) LIMIT 1').get(row.scope,source.created,source.created,source.rowid))return {allowed:false};
      }
      if(command.seat_reference||command.reply_kind==='seat_reference'){
        const ref=command.seat_reference,current=state?.seat_reference,keys=['map_id','task_id','requirement_version','showtime_id','cinema_id','expires_at','reference_only','price_confirmed'];
        if(state.source?.provider==='liangpiao'&&state.price_reference?.transactions_authorized===false){
          const price=state.price_reference,map=state.seat_map;
          if(!['text','image'].includes(row.type)||command.notice_kind||!ref||!current||Object.keys(ref).length!==keys.length||!Number.isFinite(Date.parse(ref.expires_at))||!keys.every(k=>ref[k]===current[k]&&ref[k]===price[k])||command.offer_id!==null||command.task_id!==state.task_id||ref.task_id!==state.task_id||ref.requirement_version!==state.requirement_version||ref.reference_only!==true||ref.price_confirmed!==false||Date.parse(ref.expires_at)<=Date.now()||map?.status!=='verified'||map.id!==ref.map_id||String(map.showtime_id)!==ref.showtime_id||String(map.cinema_id)!==ref.cinema_id||state.bound_order||state.order_context||state.confirmation)return {allowed:false};
        }else{
        const captured=Date.parse(state?.seat_result?.evidence?.at(-1)?.captured_at),expires=Date.parse(ref?.expires_at),now=Date.now();
        if(!['text','image'].includes(row.type)||command.notice_kind||command.offer_id!==null||!ref||!current||Object.keys(ref).length!==keys.length||!keys.every(key=>ref[key]===current[key])
          ||ref.reference_only!==true||ref.price_confirmed!==false||typeof ref.map_id!=='string'||!ref.map_id||command.task_id!==state.task_id||ref.task_id!==state.task_id||ref.requirement_version!==state.requirement_version
          ||ref.showtime_id!==state.verified_show?.showtime_id||ref.cinema_id!==String(state.mapping?.wanda_cinema_id)||ref.cinema_id!==String(state.verified_show?.cinema_id)||state.source?.provider!=='wanda'
          ||!Number.isFinite(state.verified_show?.start_time_ms)||state.verified_show.start_time_ms<=now
          ||!Number.isFinite(captured)||!Number.isFinite(expires)||captured>now||now-captured>=120000||expires<=now||expires<=captured||expires>captured+120000)return {allowed:false};
        }
      }
      if(['text','image','goods_card'].includes(row.type)&&!command.notice_kind&&command.order_observation_version!==undefined&&command.order_observation_version!==(state?.order_observation_version??0))return {allowed:false,code:'ORDER_OBSERVATION_CHANGED'};
      if(row.type==='text'&&state&&sourceMessage&&!command.notice_kind&&
         guardXianyuRepriceReply(command.identity,state,sourceMessage,command.text)!==command.text)return {allowed:false};
       if(state&&sourceMessage){
         const original= row.type==='reprice'?{...sourceMessage,order_id:null}:sourceMessage;
         const currentManual=manualPriorityQuote(state,command.identity,original);
         if(command.reply_kind==='manual_quote'&&(!currentManual||command.manual_quote_message_id!==currentManual.message_id||
           command.task_id!==state.task_id||command.text!==manualPriorityReply(currentManual)))return {allowed:false};
         // A structurally verified echo of the operator's own quote is allowed to
         // repeat that price. Everything is judged by the same invariant as the
         // manual-terms guard: only a price/discount claim or a delivery
         // condition is constrained, so a payment-verification fact that merely
         // contains an amount is not a quote override.
         const constrained=manualTermsCommand(command,row.type,{state,identity:command.identity});
         if(currentManual&&command.reply_kind!=='manual_quote'&&constrained&&(
           row.type==='goods_card'||row.type==='reprice'||['text','image'].includes(row.type)&&!command.notice_kind&&
           (command.offer_id||command.seat_reference||isQuoteOrCheckoutReply(command.text))))return {allowed:false};
       }
       if(command.reply_kind==='order_price_context'){
         if(row.type!=='text'||!sourceMessage||!state||command.task_id!==state.task_id)return {allowed:false};
         const reference=pddOrderPriceReference(command.identity,state,sourceMessage);
         if(!reference)return {allowed:false};
         const facts=await readPddPriceFacts(command.identity,reference.orderId);
         if(!consultationAllowed(facts,currentConfig.reply_stage))return {allowed:false};
         if(pddOrderPriceReply(facts,command.identity,reference.orderId)!==command.text)return {allowed:false};
       }
       if(state&&row.type==='reprice'&&(afterSaleActive(state)||newInquiryApproved(state)&&state.inquiry_context.awaiting_order))return {allowed:false};
      if(state&&afterSaleActive(state)&&command.offer_id&&!command.notice_kind&&['text','image','goods_card'].includes(row.type))return {allowed:false};
      if(session?.human&&!store.handoffNoticeAllowed(row.scope,row.id)||command.requirement_version&&command.requirement_version!==state?.requirement_version)return {allowed:false,code:session?.human?'HUMAN_TAKEOVER':'REQUIREMENT_CHANGED'};
      if(command.reply_kind==='seller_closing'&&!authorizeSellerClosing(store,row,command,sourceMessage))return {allowed:false};
      if(store.handoffNoticeAllowed(row.scope,row.id))return {allowed:true};
      const newerPending=store.db.prepare(`SELECT e.*,old.body source_body FROM events e JOIN events old ON old.id=? WHERE e.scope=old.scope AND e.rowid>old.rowid ${row.type==='reprice'?'':"AND e.status IN ('pending','running')"}`).all(row.event_id);
      const newPaidNotice=row.type==='text'&&command.identity.platform==='xianyu'&&
        ['wanda_paid','liangpiao_paid'].includes(command.notice_kind)&&sourceAge?.created>=startedAt&&
        sourceMessage?.kind==='order_paid'&&sourceMessage.id?.startsWith('platform-paid:')&&
        sourceMessage.order_id===command.order_id&&!!sourceMessage.reprice_id;
      const currentCheckoutOffer=row.type==='goods_card'&&pddQuoteShop(command.identity)&&command.checkout_chain_version===1&&
        sourceAge?.created>=startedAt&&state?.order_observation_version===command.order_observation_version&&
        state.offers?.some(o=>o.offer_id===command.offer_id&&o.task_id===state.task_id&&o.requirement_version===state.requirement_version&&
          (o.status==='delivered'||onQuoteCard(command)&&quoteCardOfferCurrent(command,state,o))&&o.options?.length===1&&o.options[0].label===command.option&&!offerExpired(o));
      if(newerPending.some(e=>{
        if(row.type==='reprice'){
          const near=JSON.parse(e.body).message,source=JSON.parse(e.source_body).message;
          const isXianyuShop=command.identity.platform==='xianyu'&&command.identity.shop_id==='2313315754';
          const confirmation=state?.confirmation;
          const sameConfirmation=isXianyuShop&&row.created>=startedAt&&sourceAge?.created>=startedAt&&confirmation?.purchase_confirmed===true&&
            confirmation.message_id===command.confirmation_message_id&&confirmation.offer_id===command.offer_id&&
            confirmation.bound_order_id===command.order_id&&confirmation.option===command.option&&state.task_id===command.task_id;
          if(!isXianyuShop){const shortText=String(near?.text||'').trim();if(near?.direction==='incoming'&&!near?.image_url&&shortText.length<=12&&!/[0-9]/u.test(shortText)&&!/\u6392|\u5ea7|\u5385|\u573a|\u5f20|\u5f71\u9662|\u6362|\u6539|\u9000|\u65e5\u671f|\u65f6\u95f4/u.test(shortText))return false;}
          return !ownSubmittedTermsEvent(store,e,row)&&!sameRepriceReminder(near,{...command,type:row.type},source,
            {allowAcknowledgement:row.created>=startedAt,allowConfirmedFollowup:sameConfirmation});
        }
        const next=JSON.parse(e.body).message;
        if(currentCheckoutOffer&&sameQuoteCardFollowup(sourceMessage,next))return false;
        if(['text','image'].includes(row.type)&&!command.notice_kind&&!command.order_id&&(command.offer_id||command.seat_reference||
          command.reply_kind==='consultation'&&state?.source?.provider==='wanda'&&!state.order_context&&!state.bound_order)&&
          (pddQuoteShop(command.identity)||command.identity.platform==='xianyu'&&command.identity.shop_id==='2313315754')&&quoteOnlyFollowup(next))return false;
        // A buyer who keeps chatting must still receive the quote already
        // being generated: a short question without any number or image
        // adds no requirement, so it must not invalidate the reply.
        if(true){
          const followText=String(next?.text||'').trim();
          if(next?.direction==='incoming'&&!next?.image_url&&followText.length<=20&&!/[0-9]/u.test(followText)&&!/\u6392|\u5ea7|\u5385|\u573a|\u5f20|\u5f71\u9662|\u6362|\u6539|\u9000|\u65e5\u671f|\u65f6\u95f4/u.test(followText))return false;
        }
        if(!newPaidNotice)return true;
        return next?.kind!=='order_paid'||!next.id?.startsWith('platform-paid:')||
          next.order_id!==command.order_id||next.reprice_id!==sourceMessage.reprice_id;
      }))return {allowed:false,code:'NEWER_BUYER_MESSAGE'};
      if(!store.db.prepare('SELECT 1 FROM events WHERE id=?').get(row.event_id)&&store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running') LIMIT 1").get(row.scope))return {allowed:false};
      if(pending.notice_kind==='reprice_ready'){
        const source=store.db.prepare("SELECT scope,type,status,body,receipt,created FROM commands WHERE id=?").get(pending.source_command_id);
        const contract=source?JSON.parse(source.body):{},proof=source?.receipt?JSON.parse(source.receipt):{};
        if(source?.scope!==row.scope||source.type!=='reprice'||source.status!=='succeeded'||proof.order_id!==pending.order_id||proof.amount_cents!==pending.target_amount_cents||contract.order_id!==pending.order_id||contract.target_amount_cents!==pending.target_amount_cents)return {allowed:false};
        const current=()=>{
          const session=store.session(row.scope),s=session?.state,notice=store.db.prepare('SELECT * FROM commands WHERE id=?').get(row.id),operation=store.db.prepare('SELECT scope,type,status,body,receipt,created FROM commands WHERE id=?').get(pending.source_command_id);
          if(!s||session.human||afterSaleActive(s)||activeConversationOrderId(s,pending.identity,{})!==pending.order_id||!notice||!['scope','event_id','type','body','status','created'].every(k=>notice[k]===row[k])||notice.status!=='running'||!operation||!['scope','type','status','body','receipt','created'].every(k=>operation[k]===source[k]))return false;
          const confirmation=s.confirmation,offer=s.offers?.find(o=>o.offer_id===contract.offer_id&&o.task_id===s.task_id&&o.requirement_version===s.requirement_version&&o.status==='delivered'),option=offer?.options?.find(o=>o.label===contract.option);
          if(s.task_id!==contract.task_id||s.requirement_version!==contract.requirement_version||!confirmation?.purchase_confirmed||confirmation.offer_id!==contract.offer_id||confirmation.option!==contract.option||confirmation.bound_order_id!==pending.order_id||confirmation.message_id!==contract.confirmation_message_id||!option||option.total_price_cents!==pending.target_amount_cents||JSON.stringify(option.seat_ids)!==JSON.stringify(contract.seat_ids))return false;
          const local=[...(s.related_orders||[]),s.bound_order].filter(f=>f?.order_id===pending.order_id&&verifiedOrder(pending.identity,f));
          if(local.some(f=>Date.parse(f.observed_at)>=source.created&&(f.status!==1||f.unpaid!==true||f.paid||f.paid_at||f.after_sale_pending||f.amount_cents!==pending.target_amount_cents)))return false;
          return !s.conversation_observation?.messages?.some(m=>m.sender==='human_or_other'&&m.direction==='outbound'&&Date.parse(m.sent_at)>=source.created&&!ownRepriceStateNotice(s,pending.identity,m));
        };
        if(!current())return {allowed:false};
        const facts=await readOrder(pending.identity,pending.order_id);
        const fresh=await business(pending.identity,'config',{}),settings={...(fresh.values||fresh),channel_allowed_buyers:fresh.channel_allowed_buyers};
        return {allowed:current()&&receptionAllowed(pending.identity,settings)&&facts.buyer_verified===true&&facts.unpaid===true&&facts.status===1&&!facts.after_sale_pending&&facts.amount_cents===pending.target_amount_cents&&store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status==='running'};
      }
      if(row.type==='reprice'){
        const source=store.db.prepare('SELECT body FROM events WHERE id=?').get(row.event_id);
        if(!source||!command.confirmation_message_id||JSON.parse(source.body).message.id!==command.confirmation_message_id||state.confirmation?.message_id!==command.confirmation_message_id)return {allowed:false};
        const o=state.offers.find(o=>o.offer_id===command.offer_id),c=state.confirmation,option=o?.options.find(v=>v.label===command.option);
        if(o&&manualPriceNotice(state,command.order_id,o.delivered_at)&&state.bound_order?.amount_cents!==option?.total_price_cents)return {allowed:false};
        if(o&&state.confirmation?.confirmation_mode!=='submitted_order'&&extraConfirmationRequired(o,JSON.parse(source.body).message.text,currentConfig))return {allowed:false};
        if(o&&(quoteRestriction({...state,source:{provider:o.provider},verified_show:o.show},currentConfig)||wandaRouteRestriction(o.provider,o.show?.cinema_name)))return {allowed:false};
        if(!c?.purchase_confirmed||c.offer_id!==o?.offer_id||c.option!==command.option||state.bound_order?.order_id!==command.order_id||c.bound_order_id!==command.order_id||o.bound_order_id&&o.bound_order_id!==command.order_id||o.task_id!==command.task_id||o.task_id!==state.task_id||o.requirement_version!==state.requirement_version||o.status!=='delivered'||offerExpired(o)||!Number.isSafeInteger(option?.total_price_cents)||option.total_price_cents<=0||option.total_price_cents!==command.target_amount_cents||JSON.stringify(option.seat_ids)!==JSON.stringify(command.seat_ids))return {allowed:false};
        return {allowed:true,target_amount_cents:option.total_price_cents};
      }
      return {allowed:true};
    }
    if(path==='/internal/agent/receipt'){
      // Same policy as the pinduoduo channel lane: an UNKNOWN receipt may
      // converge once on real terminal evidence; a confirmed one never moves.
      const row=store.db.prepare('SELECT id,scope,event_id,status,receipt FROM commands WHERE id=?').get(body.id);
      const prior=row?.receipt?JSON.parse(row.receipt):null;
      const converge=!!row&&row.status==='unknown'&&prior?.status==='unknown'&&['succeeded','failed'].includes(body.receipt?.status);
      const result=await receipt(body.id,body.receipt,{converge});
      if(converge&&result?.status===body.receipt.status)store.trace(row.scope,row.event_id,{type:'unknown_receipt_converged',command_id:row.id,from:'unknown',to:result.status,channel:'xianyu'});
      return result;
    }
    if(path==='/internal/agent/inspect')return store.inspect(checkIdentity(body.identity));
    if(path==='/internal/agent/sessions')return {ok:true,sessions:store.db.prepare('SELECT scope FROM sessions ORDER BY rowid DESC LIMIT 20').all().map(r=>store.inspect(r.scope))};
    if(path==='/internal/agent/handoff'){store.handoff(checkIdentity(body.identity),body.human===true);return {ok:true};}
    if(path==='/internal/agent/operator-sessions'){
      checkIdentity(body.identity);const sessions=store.db.prepare('SELECT s.scope,s.identity,s.human,h.expires,h.reason FROM sessions s LEFT JOIN human_holds h ON h.scope=s.scope ORDER BY s.rowid DESC').all().filter(r=>['platform','tenant_id','shop_id'].every(k=>JSON.parse(r.identity)[k]===body.identity[k]));
      if(body.action==='handoff'){
        const row=sessions.find(r=>r.scope===body.session_scope);if(!row||typeof body.human!=='boolean')throw Error('OPERATOR_SESSION_NOT_OWNED');
        const cfg=await business(body.identity,'config',{});store.handoff(row.scope,body.human,{hours:cfg.manual?.close_after_hours||0});
      }else if(body.action!=='read')throw Error('OPERATOR_ACTION_INVALID');
      return {ok:true,sessions:sessions.slice(0,40).map(r=>({scope:r.scope,buyer_id:JSON.parse(r.identity).buyer_id,human:!!store.session(r.scope).human,expires_at:r.expires?new Date(r.expires).toISOString():null,reason:r.reason}))};
    }
    if(path==='/internal/agent/preview'){
      const identity={...trialIdentity,chat_id:'66050332180'};
      const id=body.session_id||crypto.randomUUID();if(!/^[\w-]{1,80}$/.test(id)||typeof body.text!=='string'||body.text.length>8000)throw Error('PREVIEW_INPUT_INVALID');
      if(body.image)previewImage(body.image);
      const saved=store.db.prepare('SELECT state FROM preview_sessions WHERE id=?').get(id);let state=saved?JSON.parse(saved.state):newCustomerState(id,'preview');
      const messageId=crypto.randomUUID();
      if(body.image)store.db.prepare('INSERT INTO preview_images VALUES(?,?,?)').run(id,messageId,body.image);
      const cfg=await business(identity,'config',{}),gateway=gatewayFactory();
      if(!body.image&&!consultationAllowed(state.bound_order,cfg.reply_stage))return {ok:true,session_id:id,reply:'当前配置在此订单阶段暂停 AI 文字咨询。',reply_stage_paused:true,message_sent:false,transactions_enabled:false,events:[]};
      const capabilities={priceWandaQuote:(quote,s,frozen)=>priceWandaQuote(business,identity,quote,s,frozen),finalizeChannelOffer:offer=>finalizeChannelOffer(store,identity,offer,cfg),fetcher:modelFetcher,allowProbe:false,mappingCinema:reference=>mappingCinema(identity,reference,state),imageForVision:async()=>{
        const source=imageSource(state),row=store.db.prepare('SELECT image_data FROM preview_images WHERE preview_id=? AND message_id=?').get(id,source.message_id);
        if(!row)throw Error('TASK_IMAGE_UNAVAILABLE');
        return previewImage(row.image_data);
      },recognizeImage:async(data,city)=>{
        const uploaded=await timedStage('preview:'+id,id,'debug_image_upload','local_debug_image',()=>internalCall(plugin,'/internal/ticket-image/upload',{tenant_id:identity.tenant_id,accountUnb:identity.shop_id,data:data.split(',')[1]},secret));
        const r=await timedStage('preview:'+id,id,'recognize_url','debug_uploaded_url',()=>business(identity,'recognize',{image_url:uploaded.imageUrl,city_name:city})),result=recognitionView(r);
        if(r.show_id&&r.cinema_id)result.show.reference=store.reference(scopeKey(identity),'shows',{row:{showId:r.show_id,movieId:r.movie_id,movieName:r.movie_name,hallName:r.hall_name,startTime:r.start_time},cinema_id:r.cinema_id,cinema_name:r.cinema_name});return {result};
      },liangpiao:(args,s)=>liangpiao(identity,args,s,cfg)};
      const modelConfig=resolveAgentConfig(cfg,env);
        const provider=createChatProvider({apiKey:modelConfig.api_key,model:modelConfig.model,endpoint:modelConfig.endpoint,thinking:modelConfig.model.startsWith('deepseek')?false:undefined,fetcher:modelFetcher});
      const result=await turn({state,message:{id:messageId,text:body.text,image:body.image},env,gateway,provider,capabilities,config:{...cfg,knowledge:JSON.stringify(cfg.knowledge||{})},onEvent:e=>{if(e.type!=='delta')store.trace('preview:'+id,id,e);},persist:s=>{state=s;store.db.prepare('INSERT OR REPLACE INTO preview_sessions VALUES(?,?)').run(id,JSON.stringify(s));}});
      return {ok:true,session_id:id,reply:guardMissingOrderClaim(result.reply,state,identity,{text:body.text}),history:state.task_history,ticket:{status:state.quote?.status||'inquiry',provider:state.source?.provider==='liangpiao'?'LIANGPIAO':'WANDA',fields:state.request,quote:state.quote,view:{svg:result.image?.svg,map:state.seat_map}},message_sent:false,transactions_enabled:false,events:result.events};
    }
    if(path==='/internal/agent/inquiry'){checkIdentity(body.identity);return liangpiao(body.identity,body.args,body.state);}
    if(path==='/internal/agent/business'){checkIdentity(body.identity);if(!['config','recognize','rasterize'].includes(body.action))throw Error('BUSINESS_ACTION_NOT_ALLOWED');const value=await business(body.identity,body.action,body.args);if(body.action==='recognize'&&value.show_id&&value.cinema_id)value.reference=store.reference(scopeKey(body.identity),'shows',{row:{showId:value.show_id,movieId:value.movie_id,movieName:value.movie_name,hallName:value.hall_name,startTime:value.start_time},cinema_id:value.cinema_id,cinema_name:value.cinema_name});if(body.action==='recognize'){value.public_recognition=recognitionView(value);store.reference(scopeKey(body.identity),'recognition_evidence',{...value,public_recognition:undefined});}return value;}
    throw Error('NOT_FOUND');
  }
  async function guardedHandle(path,body){
    if(path==='/internal/agent/authorize'||path==='/internal/agent/taobao-trade-verify'){
      const row=path==='/internal/agent/authorize'?store.db.prepare('SELECT scope,body,event_id FROM commands WHERE id=?').get(body.id):store.db.prepare('SELECT scope,body FROM taobao_trade_commands WHERE id=?').get(String(body.command_id||'').replace(/^agent_/,''));
      if(row){const command=JSON.parse(row.body),state=store.session(row.scope)?.state;if(state)reconcileTerms(row.scope,command.identity,state,row.event_id||null);}
    }
    let quoteHistory;
    if(path==='/internal/agent/authorize'){quoteHistory=await quoteSendHistory.check(body.id,{includePauseHistory:true});if(!quoteHistory.allowed)return quoteHistory;}
    if(path==='/internal/agent/taobao-trade-verify'){const row=store.db.prepare('SELECT * FROM taobao_trade_commands WHERE id=?').get(String(body.command_id||'').replace(/^agent_/,''));if(row?.kind==='reprice_trade'){const c=JSON.parse(row.body);if(humanTermsBoundary(store.session(row.scope)?.state,c.identity))return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};}}
    let ticketSnapshot=null;
    if(path==='/internal/agent/authorize'){
      const row=store.db.prepare('SELECT body,type FROM commands WHERE id=?').get(body.id),c=row&&JSON.parse(row.body);
      if(row?.type==='image'&&['pinduoduo','xianyu','taobao'].includes(c?.identity?.platform)&&c.notice_kind==='issuance'){
        ticketSnapshot={body:row.body,binding:JSON.stringify(store.db.prepare('SELECT * FROM issuance_bindings WHERE order_id=?').get(c.issuance_order_id))};
      }
    }
    const result=await handle(path,body);
    const mirrorAllows=()=>{
      let row;
      if(path==='/internal/agent/authorize')row=store.db.prepare('SELECT scope,type,body,event_id,created FROM commands WHERE id=?').get(body.id);
      else if(path==='/internal/agent/taobao-trade-verify')row=store.db.prepare('SELECT scope,kind type,body,order_id FROM taobao_trade_commands WHERE id=?').get(String(body.command_id||'').replace(/^agent_/,''));
      if(row){const c=JSON.parse(row.body),state=store.session(row.scope)?.state,source=row.event_id&&store.db.prepare('SELECT created FROM events WHERE id=?').get(row.event_id);if(humanTermsBoundary(state,c.identity)&&manualTermsCommand(c,row.type,{state,identity:c.identity})||manualReplySuperseded(state,c.identity,c,row.type,source?.created??row.created))return false;}
      if(!row||!['reprice','ship','reprice_trade','ship_order','refund_agree','refund_refuse'].includes(row.type))return true;
      const c=JSON.parse(row.body),m=manualOrders.get(c.identity,c.order_id||row.order_id||c.payload?.order_id);
      return !m||!m.after_sale_pending&&![3,4,5,6].includes(m.status);
    };
    if(result.allowed===true&&!mirrorAllows())return {allowed:false,code:'MANUAL_OR_TERMINAL_ORDER_GUARD'};
    if(path==='/internal/agent/authorize'&&result.allowed===true){
      // Issuance.authorize already rechecks binding, payment, epoch and reception
      // after its reads. Ticket images have no human-pause policy; avoid a
      // second identical full authorization before returning the first wire.
      let ticketRow=store.db.prepare('SELECT scope,type,body,status FROM commands WHERE id=?').get(body.id);
      const ticketBody=ticketRow&&JSON.parse(ticketRow.body);
      if(ticketRow?.type==='image'&&['pinduoduo','xianyu','taobao'].includes(ticketBody?.identity?.platform)&&ticketBody.notice_kind==='issuance'){
        if(ticketBody.identity.platform!=='pinduoduo'){
          const snapshot=await business(ticketBody.identity,'settings_read',{}),values=snapshot.values||snapshot;
          if(!receptionAllowed(ticketBody.identity,{...values,...values.features,channel_allowed_buyers:snapshot.channel_allowed_buyers}))return {allowed:false};
          ticketRow=store.db.prepare('SELECT scope,type,body,status FROM commands WHERE id=?').get(body.id);
        }
        const binding=store.db.prepare('SELECT * FROM issuance_bindings WHERE order_id=?').get(ticketBody.issuance_order_id);
        return ticketSnapshot&&ticketRow?.body===ticketSnapshot.body&&JSON.stringify(binding)===ticketSnapshot.binding
          &&binding?.command_id===body.id&&binding.image_data===ticketBody.png&&ticketRow.status==='running'&&!store.session(ticketRow.scope)?.human
          &&issuance.current({...ticketBody,id:body.id})?result:{allowed:false};
      }
      const pause=await humanPause.check({id:body.id,...(quoteHistory?.pause_history?{pause_history:quoteHistory.pause_history}:{})});
      if(!pause.allowed)return pause.deferred?{allowed:false,deferred:true,until:pause.until}:{allowed:false,code:pause.code||'HUMAN_PAUSE_GUARD'};
      const final=await handle('/internal/agent/authorize',{id:body.id});
      if(final.allowed!==true)return final;
      if(!mirrorAllows())return {allowed:false,code:'MANUAL_OR_TERMINAL_ORDER_GUARD'};
      const freshReply=store.db.prepare('SELECT * FROM commands WHERE id=?').get(body.id);
      if(freshReply&&staleInquiryReply(store,freshReply))return {allowed:false,code:'INQUIRY_REPLY_SUPERSEDED'};
      // The final authorization can itself await configuration/official reads.
      // Recheck the original capture time after that await; never renew it.
      if(pause.history_checked&&quotePauseHistory(quoteHistory?.pause_history,JSON.parse(freshReply.body).identity,pause.wait_seconds)){store.trace(freshReply.scope,freshReply.event_id,{type:'quote_send_pause_history_reused',command_id:body.id});return {...final,human_pause_seconds:0};}
      return pause.wait_seconds>0?{...final,human_pause_seconds:pause.wait_seconds}:final;
    }
    return result;
  }
  return {sendOutcomeIdle:sendOutcomeReview.idle,processOne,delayedAckOne,syncOne,fulfillOne:async()=>await taobao.fulfillOne()||await fulfillment.tick(),interceptOne:()=>intercept.tick(),resolutionOne:()=>resolution.tick(),noticeOne:()=>purchasePaidNotices.tick(),postOne:async()=>{store.expireDispatchOne();channels.expireOne();store.retirePendingPddQuoteCards();
    // Agent A's unknown-outcome review runs BEFORE the event-side checks so a
    // receipt that settles in this tick is visible to verifyTick/recoveryTick,
    // instead of letting verify_pending time out to manual_review first.
    // Agent D's budget recovery runs first: a degraded turn must leave a durable
    // task behind before anything else claims this tick.
    const budget=await budgetRecoveryTick(store);
    const reviewed=await sendOutcomeReview.tick();
    // Event lifecycle / recovery loop: absolute command lifetime, then the
    // receipt check (verify_pending), then the bounded rebuild queue.
    sweepCommandLifetimes({store});verifyTick({store,startedAt});recoveryTick({store});
    return budget||reviewed||await receiptEffects.tick()||await taobaoPaymentNotice.tick()||await guide.tick()||reviewUnfinishedCard()||await repriceReview.tick();},recover:()=>taobao.recover(),handle:guardedHandle,readOrder,liangpiao,verifyOfferQuote,
    recoveryOne:()=>recoveryTick({store}),verifyOne:()=>verifyTick({store,startedAt}),sweepExpired:()=>sweepCommandLifetimes({store})};
}
export async function startRuntime(env=process.env){
  const secret=()=>secretFrom(env),dir=env.AGENT_DATA_DIR||fileURLToPath(new URL('../data/runtime/',import.meta.url));await mkdir(dir,{recursive:true});
  const store=new RuntimeStore(resolve(dir,'agent.sqlite')),service=createRuntimeService({store,env,secret});
  service.recover();
  const {monitorEventLoopDelay}=await import('node:perf_hooks');
  const loopDelay=monitorEventLoopDelay({resolution:20});loopDelay.enable();
  let prevCpu=process.cpuUsage();
  setInterval(()=>{const maxMs=Math.round(loopDelay.max/1e6);loopDelay.reset();const usedCpu=process.cpuUsage(prevCpu);prevCpu=process.cpuUsage();if(maxMs>=800)try{store.trace('system','event-loop',{type:'event_loop_lag',max_ms:maxMs,window_cpu_ms:Math.round((usedCpu.user+usedCpu.system)/1000)});}catch{}},5000).unref();
  const timer=setInterval(()=>service.processOne().catch(()=>{}),250);
  // 发布吞吐：每秒一次在积压上千时会拖几十分钟，提到 4 次/秒。
  const syncTimer=setInterval(()=>service.syncOne().catch(()=>{}),250);
  const fulfillTimer=setInterval(()=>service.fulfillOne().catch(()=>{}),1000);
  const postTimer=setInterval(()=>service.postOne().catch(()=>{}),1000);
  const ackTimer=setInterval(()=>{try{service.delayedAckOne();}catch{}},1000);
  const noticeTimer=setInterval(()=>service.noticeOne().catch(()=>{}),1000);
  const interceptTimer=setInterval(()=>service.interceptOne().catch(()=>{}),1000);
  const resolutionTimer=setInterval(()=>service.resolutionOne().catch(()=>{}),1000);
  const server=http.createServer(async(req,res)=>{
    try{
      if(req.method==='GET'&&req.url==='/healthz'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({ok:true,runtime:2,trial:trialIdentity,worker_busy:false}));}
      const chunks=[];let size=0;for await(const b of req){size+=b.length;if(size>8*1024*1024)throw Error('BODY_TOO_LARGE');chunks.push(b);}const raw=Buffer.concat(chunks).toString('utf8');
      if(!verifyInternal(await secret(),req.headers,raw)){res.writeHead(401);return res.end('{}');}
      const result=await service.handle(req.url,JSON.parse(raw));res.writeHead(req.url==='/internal/agent/events'?202:200,{'content-type':'application/json'});res.end(JSON.stringify(result));
    }catch(e){console.error('agent request stack',e&&e.stack||e);console.error('agent request failed',JSON.stringify({path:['/internal/agent/channel-claim','/internal/agent/authorize'].includes(req.url)?req.url:'other',code:/^[A-Z][A-Z0-9_]{1,100}$/.test(e.message||'')?e.message:/^[A-Z][A-Z0-9_]{1,100}$/.test(e.code||'')?e.code:'UNKNOWN_ERROR'}));res.writeHead(e.message==='NOT_FOUND'?404:400,{'content-type':'application/json'});res.end(JSON.stringify({error:e.message==='TRIAL_SCOPE_REJECTED'?e.message:'AGENT_REQUEST_FAILED',code:/^[A-Z][A-Z0-9_]{1,100}$/.test(e.message||'')?e.message:'UNKNOWN_ERROR'}));}
  }).listen(Number(env.AGENT_PORT||19921),'127.0.0.1');
  const stop=()=>{clearInterval(timer);clearInterval(syncTimer);clearInterval(fulfillTimer);clearInterval(postTimer);clearInterval(ackTimer);clearInterval(noticeTimer);clearInterval(interceptTimer);clearInterval(resolutionTimer);server.close(()=>{store.close();process.exit(0);});try{server.closeAllConnections?.();}catch{}setTimeout(()=>{try{store.close();}catch{}process.exit(0);},3000).unref();};process.once('SIGTERM',stop);process.once('SIGINT',stop);return {server,store,service};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)startRuntime().catch(e=>{console.error('Runtime startup failed:',e.code||e.message);process.exitCode=1;});
import {pollHint} from './poll-hint.mjs';
