import {purchaseTerms} from './purchase-continuity.mjs';
export function refreshConfirmedInventory(state,previous,next,now=Date.now()){
 const a=previous?.options?.[0],b=next?.options?.[0],age=now-Date.parse(b?.quote?.captured_at);
 if(previous?.status!=='delivered'||previous.provider!=='wanda'||previous.task_id!==state.task_id||previous.requirement_version!==state.requirement_version||previous.options.length!==1||next?.options?.length!==1||!purchaseTerms(previous,a)||purchaseTerms(previous,a)!==purchaseTerms(next,b)||b.quote?.status!=='quoted'||b.quote.availability_pending===true||!Number.isFinite(age)||age< -2000||age>=120000)return false;
 // The caller has matched an existing durable buyer confirmation. Preserve
 // its exact full contract and customer settlement, replacing inventory only.
 a.quote=structuredClone(b.quote);state.quote=a.quote;state.seat_reference=null;state.price_reference=null;
 return true;
}
