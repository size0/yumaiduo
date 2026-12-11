// Decode known business failures without exposing arbitrary SDK bodies/secrets.
const businessFailures = Object.freeze({
 FAIL_BIZ_PC_NOT_SUPPORT_PUBLISH_OR_EDIT:'闲鱼明确拒绝此商品网页发布，请使用闲鱼 App 发布。',
 FAIL_SYS_SESSION_EXPIRED:'闲鱼登录会话已过期，需要重新登录店铺。',
 FAIL_SYS_TOKEN_EXOIRED:'闲鱼登录令牌已过期，需要重新登录店铺。',
 FAIL_SYS_TOKEN_EXPIRED:'闲鱼登录令牌已过期，需要重新登录店铺。',
 FAIL_SYS_ILLEGAL_ACCESS:'闲鱼拒绝当前访问，请核查店铺授权。',
 UPSTREAM_NO_RESPONSE:'鱼麦多调用闲鱼时上游无响应，发布结果尚未确认。'
});
function knownFailure(error){
 const values=[error?.message,error?.body?.message,error?.body?.error?.message,
  error?.body?.data?.message];
 for(const value of values){
  if(typeof value!=='string')continue;
  for(const code of Object.keys(businessFailures)){
   if(code==='UPSTREAM_NO_RESPONSE'?value.includes('上游无响应'):
     new RegExp(`(?:^|[^A-Z0-9_])${code}(?=$|[^A-Z0-9_])`).test(value))
    return {upstreamReason:code,message:businessFailures[code]};
  }
 }
 return {};
}
export function upstreamDiagnostic(error){
 const code=error?.code;
 return {reason:typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,99}$/.test(code)?code:'UPSTREAM_RESULT_UNKNOWN',
  ...(Number.isInteger(error?.status)&&error.status>=400&&error.status<=599?{httpStatus:error.status}:{}),
  ...(['shop','channels','categories','badwords','publish','polish_all'].includes(error?.operationStage)?{stage:error.operationStage}:{}),
  ...knownFailure(error)};
}
export async function stage(name,fn){
 try{return await fn();}catch(error){
  // Retain the original SDK error identity/code. Only attach safe local metadata.
  if(error&&typeof error==='object'){error.operationStage=name;error.publishWriteAttempted=['publish','polish_all'].includes(name);}
  throw error;
 }
}
