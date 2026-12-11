import {safeDiagnostic} from './safe-diagnostic.mjs';
const phases=new Set(['authorize','image_prepare','send_authorize','human_pause','send_submit','send_result']);
const network=new Set(['ECONNRESET','ECONNREFUSED','EPIPE','ENOTFOUND','EAI_AGAIN','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','FETCH_FAILED']);
// These two business enums are part of PluginApiError's documented contract.
const sdkCodes=new Set(['E_QUOTA_EXCEEDED','E_FORBIDDEN']);
export function sendDiagnostic(error,{stage,submitted,started,now=Date.now()}){
 const original=safeDiagnostic(error),source=error?.diagnostic||error||{};
 const status=source.http_status??source.status??source.statusCode;
 const code=source.code??source.upstream_code??error?.cause?.code;
 const name=error?.name;
 const category=name==='TimeoutError'||code==='ETIMEDOUT'||code==='TIMEOUT'?'TIMEOUT':network.has(code)||network.has(error?.cause?.code)?'NETWORK':status===429?'RATE_LIMITED':[401,403].includes(status)?'AUTHORIZATION':Number.isInteger(status)&&status>=400&&status<=599?'HTTP_ERROR':'UNCLASSIFIED';
 return {...original,stage:phases.has(stage)?stage:'authorize',submission_started:submitted===true,elapsed_ms:Math.max(0,Math.min(3600000,now-started)),category,
  ...(sdkCodes.has(error?.code)?{upstream_code:error.code}:{}),
  ...(Number.isInteger(status)&&status>=400&&status<=599?{http_status:status}:{})};
}
