import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {safeDiagnostic,boundedErrorBody} from './safe-diagnostic.mjs';
export function signedHeaders(secret,body){const timestamp=String(Date.now());return {'Content-Type':'application/json','X-Yumaiduo-Timestamp':timestamp,'X-Yumaiduo-Signature':createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex')};}
export function verifyInternal(secret,headers,raw){const t=headers['x-yumaiduo-timestamp'],signature=headers['x-yumaiduo-signature'];if(!secret||typeof t!=='string'||!Number.isFinite(Number(t))||Math.abs(Date.now()-Number(t))>300000||typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))return false;const expected=createHmac('sha256',secret).update(t+'.'+raw).digest('hex');return timingSafeEqual(Buffer.from(expected),Buffer.from(signature));}
export async function signedCall(base,path,body,secret,timeout=15000){
  const raw=JSON.stringify(body);let r;
  try{r=await fetch(new URL(path,base),{method:'POST',body:raw,headers:signedHeaders(secret,raw),redirect:'error',signal:AbortSignal.timeout(timeout)});}catch(cause){const error=Error('INTERNAL_REQUEST_FAILED');error.code='INTERNAL_REQUEST_FAILED';error.diagnostic=safeDiagnostic({code:cause?.name==='TimeoutError'?'TIMEOUT':'FETCH_FAILED'},{path});throw error;}
  if(!r.ok){const details=await boundedErrorBody(r),error=Error('INTERNAL_HTTP_'+r.status);error.code='INTERNAL_HTTP_'+r.status;error.diagnostic=safeDiagnostic({...details,http_status:r.status},{path});throw error;}
  const text=await r.text();if(text.length>8*1024*1024)throw Error('INTERNAL_RESPONSE_TOO_LARGE');return JSON.parse(text);
}
export function customerBusiness(identity,action,args,env=process.env,{signal}={}){
  if(signal&&action!=='recognize')throw Error('READ_CANCELLATION_ACTION_INVALID');
  signal?.throwIfAborted();
  if(!env.CUSTOMER_BUSINESS_DATA_DIR)throw Error('CUSTOMER_BUSINESS_DATA_DIR_REQUIRED');
  return new Promise((resolve,reject)=>{
    const child=spawn(env.CUSTOMER_BUSINESS_PYTHON||'python3',['-I','-X','utf8',fileURLToPath(new URL('./backend_bridge.py',import.meta.url))],{cwd:fileURLToPath(new URL('../business/python/',import.meta.url)),env,stdio:['pipe','pipe','ignore'],windowsHide:true});
    child.stdout.setEncoding('utf8');
    let out='',ended=false,failure,killTimer;
    const cancel=()=>{try{child.kill();}catch{failure=Error('CUSTOMER_BUSINESS_STOP_FAILED');}if(!killTimer)killTimer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)try{child.kill('SIGKILL');}catch{failure=Error('CUSTOMER_BUSINESS_STOP_FAILED');}},1000);};
    signal?.addEventListener('abort',cancel,{once:true});
    const cleanup=()=>{clearTimeout(timer);clearTimeout(killTimer);signal?.removeEventListener('abort',cancel);};
    const timer=setTimeout(()=>{failure=Error('CUSTOMER_BUSINESS_TIMEOUT');child.kill();if(!signal)reject(failure);},45000);
    child.stdout.on('data',b=>{out+=b;if(out.length>8*1024*1024){child.kill();}});
    child.on('error',()=>{failure=Error('CUSTOMER_BUSINESS_START_FAILED');if(signal&&Number.isInteger(child.pid))return;ended=true;cleanup();reject(failure);});
    child.on('close',()=>{cleanup();if(ended)return;if(signal?.aborted||failure){reject(signal?.aborted?signal.reason:failure);return;}try{const value=JSON.parse(out);if(value.ok)resolve(value.data);else reject(Error('CUSTOMER_BUSINESS_'+value.error));}catch(e){reject(e);}});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({identity,action,args}));if(signal?.aborted)cancel();
  });
}
