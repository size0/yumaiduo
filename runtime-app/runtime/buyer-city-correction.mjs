// City names are accepted only from the read-only directory, never inferred
// from the length of a Chinese phrase or from an OCR match.
const directories=new Map();
const norm=v=>String(v||'').trim().replace(/市$/u,'');
export function cityCorrectionText(message){
 if(message.kind||message.order_id||message.image||message.image_url||message.origin)return null;
 const match=/^(?:(?:城市是|是))?([\p{Script=Han}]{2,8})[。！!]?$/u.exec(String(message.text||'').trim());
 return match?norm(match[1]):null;
}
export async function applyBuyerCityCorrection({state,message,identity={},readCities,patch,now=Date.now()}){
 const text=cityCorrectionText(message);
 if(!text||!state.request?.city_name||!state.recognition||!readCities||norm(state.request.city_name)===text||state.buyer_city_correction?.message_id===message.id)return false;
 const key=JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id]);
 let entry=directories.get(key);
 if(!entry||entry.expires<=now){
  if(directories.size>=128)directories.delete(directories.keys().next().value);
  entry={expires:now+30000,promise:null};directories.set(key,entry);
  entry.promise=Promise.resolve().then(readCities).then(value=>{
   if(value?.status!=='success'||!Array.isArray(value.items))return [];
   const names=value.items.map(row=>({name:norm(row.cityName||row.city_name||row.name),code:String(row.code||row.cityCode||row.city_code||row.id||'')})).filter(row=>row.name);
   entry.expires=Date.now()+3600000;return names;
  }).catch(()=>[]);
 }
 const names=await entry.promise;
 const matches=names.filter(row=>row.name===text);if(matches.length!==1)return false;
 const correction={message_id:message.id,task_id:state.task_id,previous_city:state.request.city_name,city_name:text,city_code:matches[0].code,source:'buyer_text_official_city_directory',transactions_authorized:false};
 const protectedOrder=!!state.bound_order||!!state.order_context?.order_id||!!state.order_lookup?.order_id||!!state.order_notice?.order_id||!!state.after_sale_context||!!state.confirmation?.purchase_confirmed||!!state.confirmed_purchase||(state.operations||[]).some(o=>['pending','running','unknown','succeeded'].includes(o.status))||['pending','unknown','price_ready'].includes(state.price_probe?.status);
 if(protectedOrder){state.buyer_city_correction={...correction,status:'order_review'};return true;}
 patch(state,{city_name:text,hall:''});
 state.buyer_city_correction={...correction,status:'applied',requirement_version:state.requirement_version};
 state.provenance.city_name={source:'buyer_message',origin:'text',message_id:message.id,value:text};
 return true;
}
export function cityCorrectionEpoch(state){const c=state?.buyer_city_correction;return c?.status==='applied'&&c.task_id===state.task_id?c.task_id+':'+c.message_id:null;}
export function assertCityReference(state,ref){const epoch=cityCorrectionEpoch(state);if(!epoch)return;if(ref?.city_correction_epoch!==epoch)throw Object.assign(Error('买家已纠正城市，请按当前城市重新查询影院和场次，不复用旧引用。'),{code:'CITY_CORRECTION_REFERENCE_STALE'});if(ref.kind==='cinemas'&&(!state.buyer_city_correction.city_code||String(ref.row?.cityCode)!==state.buyer_city_correction.city_code))throw Object.assign(Error('影院目录实际城市与买家纠正不一致。'),{code:'CITY_CORRECTION_CINEMA_MISMATCH'});}
