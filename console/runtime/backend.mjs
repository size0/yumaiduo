import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHmac,timingSafeEqual} from 'node:crypto';
export function signedHeaders(secret,body){const timestamp=String(Date.now());return {'Content-Type':'application/json','X-Yumaiduo-Timestamp':timestamp,'X-Yumaiduo-Signature':createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex')};}
export function verifyInternal(secret,headers,raw){const t=headers['x-yumaiduo-timestamp'],signature=headers['x-yumaiduo-signature'];if(!secret||typeof t!=='string'||!Number.isFinite(Number(t))||Math.abs(Date.now()-Number(t))>300000||typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))return false;const expected=createHmac('sha256',secret).update(t+'.'+raw).digest('hex');return timingSafeEqual(Buffer.from(expected),Buffer.from(signature));}
export async function signedCall(base,path,body,secret,timeout=15000){
  const raw=JSON.stringify(body),r=await fetch(new URL(path,base),{method:'POST',body:raw,headers:signedHeaders(secret,raw),redirect:'error',signal:AbortSignal.timeout(timeout)});
  if(!r.ok){let detail='';try{detail=(await r.text()).slice(0,400);}catch{}
    let code='';
    try{const parsed=JSON.parse(detail);code=String(parsed.code||parsed.error||'');}catch{const found=detail.match(/[A-Z][A-Z0-9_]{3,90}/);code=found?found[0]:'';}
    throw Error('INTERNAL_HTTP_'+r.status+(/^[A-Z][A-Z0-9_]{1,90}$/.test(code)?':'+code:''));}
  const text=await r.text();if(text.length>8*1024*1024)throw Error('INTERNAL_RESPONSE_TOO_LARGE');return JSON.parse(text);
}
export function originalBusiness(identity,action,args,env=process.env){
  if(!env.ORIGINAL_BACKEND_ROOT)throw Error('ORIGINAL_BACKEND_ROOT_REQUIRED');
  return new Promise((resolve,reject)=>{
    const child=spawn(env.ORIGINAL_PYTHON||'python3',[fileURLToPath(new URL('./backend_bridge.py',import.meta.url))],{cwd:env.ORIGINAL_BACKEND_ROOT,env,stdio:['pipe','pipe','ignore'],windowsHide:true});
    let out='',ended=false;const timer=setTimeout(()=>{child.kill();reject(Error('ORIGINAL_BUSINESS_TIMEOUT'));},45000);
    child.stdout.on('data',b=>{out+=b;if(out.length>8*1024*1024){child.kill();}});
    child.on('error',()=>{ended=true;clearTimeout(timer);reject(Error('ORIGINAL_BUSINESS_START_FAILED'));});
    child.on('close',()=>{clearTimeout(timer);if(ended)return;try{const value=JSON.parse(out);if(value.ok)resolve(value.data);else reject(Error('ORIGINAL_BUSINESS_'+value.error));}catch(e){reject(e);}});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({identity,action,args}));
  });
}
