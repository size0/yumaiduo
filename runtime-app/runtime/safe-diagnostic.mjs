const routes=new Set(['/internal/orders/read','/internal/chat/read','/internal/messages/read','/internal/agent/authorize','/internal/agent/reprice-attempt']);
const stages=new Set(['request','authorize','order_precheck','authorize_recheck','attempt_record','change_price','order_readback']);
const tools=new Set(['read_order','bind_order','confirm_offer','request_reprice','query_wanda_seats','quote_selected_seats']);
const causes=new Set(['CONVERSATION_ORDER_CHANGED','HUMAN_TAKEOVER','ORDER_CONTEXT_SOURCE_REQUIRED','ORDER_CONTEXT_IDENTITY_UNVERIFIED','ORDER_IDENTITY_UNVERIFIED','ORDER_NOT_UNPAID','PROBE_CLEANUP_PENDING','PROBE_CONTEXT_UNVERIFIED']);
const probeRoutes=new Set(['/api/order/internal/wplus-price','/api/order/internal/wplus-recovery','/api/showtime/seats']);
const probeCodes=new Set(['WPLUS_RECOVERY_SCOPE_DENIED','WPLUS_OFFERS_TIMEOUT','WPLUS_OFFERS_UPSTREAM_FAILED','WPLUS_OFFERS_DECRYPT_FAILED','WPLUS_OFFERS_SHAPE_INVALID','WPLUS_NO_ELIGIBLE_ACCOUNT','WPLUS_READ_ACCOUNT_UNAVAILABLE','WPLUS_READ_ACCOUNT_UNVERIFIED','PREFLIGHT_TIMEOUT','PREFLIGHT_FAILED','WPLUS_ALLOCATION_INCOMPLETE','WPLUS_ACTIVITY_SELECTION_FAILED','PRICE_ALLOCATION_CONFLICT','WPLUS_PROBE_FAILED']);
const probeStages=new Set(['RECOVERY_SCOPE','ACCOUNT_SELECTION','REALTIME_SEATS','SEAT_SELECTION','ORIGINAL_PRICE','CREATE_ORDER','INITIAL_ORDER_STATUS','AVAILABLE_OFFERS','ACTIVITY_SELECTION','CANCEL_VERIFY','SEAT_RECOVERY']);
// Codes are selected enums, never upstream free text, headers or response bodies.
const codes=new Set(['OFFICIAL_ORDER_READ_FAILED','OFFICIAL_ORDER_BUYER_MISMATCH','OFFICIAL_ORDER_SHOP_MISMATCH','OFFICIAL_ORDER_ID_MISMATCH','OFFICIAL_ORDER_SESSION_MISMATCH','OFFICIAL_ORDER_BUYER_CONFLICT','ORDER_READ_UNAUTHORIZED','ORDER_READ_ARGUMENTS_INVALID','ORDER_READ_ID_INVALID','E_XY_ORDER_NOT_FOUND','UNAUTHORIZED','FORBIDDEN','RATE_LIMITED','TIMEOUT','FETCH_FAILED','INTERNAL_RESPONSE_INVALID','REPRICE_ATTEMPT_EXISTS']);
export function safeDiagnostic(error,{stage='request',path}={}){
 const source=error?.diagnostic||error||{},status=source.http_status??source.status??source.statusCode;
 const code=source.upstream_code??source.errorCode??source.code;
 const route=path||source.path,probe=probeRoutes.has(route);
 return {stage:stages.has(stage)?stage:'request',...(routes.has(route)||probe?{path:route}:{}),...(Number.isInteger(status)&&status>=400&&status<=599?{http_status:status}:{}),...(codes.has(code)||probe&&probeCodes.has(code)?{upstream_code:code}:{}),...(probe&&probeStages.has(source.upstream_stage)?{upstream_stage:source.upstream_stage}:{}),...(tools.has(source.tool)?{tool:source.tool}:{}),...(causes.has(source.cause_code)?{cause_code:source.cause_code}:{})};
}
export async function boundedErrorBody(response){
 const reader=response.body?.getReader();if(!reader)return {};
 let size=0,text='';const decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384)return {};text+=decoder.decode(value,{stream:true});}const obj=JSON.parse(text);return {upstream_code:codes.has(obj.error)?obj.error:codes.has(obj.code)?obj.code:undefined};}catch{return {};}finally{await reader.cancel().catch(()=>{});}
}
