const routes=new Set(['/internal/orders/read','/internal/chat/read','/internal/messages/read','/internal/agent/authorize','/internal/agent/reprice-attempt']);
const stages=new Set(['request','authorize','order_precheck','authorize_recheck','attempt_record','change_price','order_readback']);
// Codes are selected enums, never upstream free text, headers or response bodies.
const codes=new Set(['OFFICIAL_ORDER_READ_FAILED','OFFICIAL_ORDER_BUYER_MISMATCH','OFFICIAL_ORDER_SHOP_MISMATCH','OFFICIAL_ORDER_ID_MISMATCH','OFFICIAL_ORDER_SESSION_MISMATCH','OFFICIAL_ORDER_BUYER_CONFLICT','ORDER_READ_UNAUTHORIZED','ORDER_READ_ARGUMENTS_INVALID','ORDER_READ_ID_INVALID','E_XY_ORDER_NOT_FOUND','UNAUTHORIZED','FORBIDDEN','RATE_LIMITED','TIMEOUT','FETCH_FAILED','INTERNAL_RESPONSE_INVALID','REPRICE_ATTEMPT_EXISTS']);
export function safeDiagnostic(error,{stage='request',path}={}){
 const source=error?.diagnostic||error||{},status=source.http_status??source.status??source.statusCode;
 const code=source.upstream_code??source.errorCode??source.code;
 return {stage:stages.has(stage)?stage:'request',...(routes.has(path||source.path)?{path:path||source.path}:{}),...(Number.isInteger(status)&&status>=400&&status<=599?{http_status:status}:{}),...(codes.has(code)?{upstream_code:code}:{})};
}
export async function boundedErrorBody(response){
 const reader=response.body?.getReader();if(!reader)return {};
 let size=0,text='';const decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384)return {};text+=decoder.decode(value,{stream:true});}const obj=JSON.parse(text);return {upstream_code:codes.has(obj.error)?obj.error:codes.has(obj.code)?obj.code:undefined};}catch{return {};}finally{await reader.cancel().catch(()=>{});}
}
