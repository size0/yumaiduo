import * as fs from 'node:fs';
import {dirname,join} from 'node:path';
import {randomUUID,createHmac} from 'node:crypto';

export function writeBackendSecretAtomic(path,value,io=fs){
 if(typeof value?.webhookSecret!=='string'||!value.webhookSecret)throw Error('BACKEND_SECRET_REQUIRED');
 let original;try{original=io.lstatSync(path);if(original.isSymbolicLink())throw Error('SECRET_SYMLINK_REJECTED');}catch(error){if(error.code!=='ENOENT')throw error;}
 const owner=original||io.statSync(dirname(path));
 const stage=join(dirname(path),'.backend-secret-'+process.pid+'-'+randomUUID());
 let fd,renamed=false;
 try{
  fd=io.openSync(stage,'wx',0o600);
  io.writeFileSync(fd,JSON.stringify(value));
  const staged=io.fstatSync(fd);
  if(staged.uid!==owner.uid||staged.gid!==owner.gid)io.fchownSync(fd,owner.uid,owner.gid);
  io.fchmodSync(fd,0o600);io.fsyncSync(fd);io.closeSync(fd);fd=undefined;
  const saved=JSON.parse(io.readFileSync(stage,'utf8'));
  if(saved.webhookSecret!==value.webhookSecret)throw Error('SECRET_STAGE_VERIFICATION_FAILED');
  io.renameSync(stage,path);renamed=true;
  const directory=io.openSync(dirname(path),'r');
  try{io.fsyncSync(directory);}finally{io.closeSync(directory);}
 }finally{
  if(fd!==undefined)try{io.closeSync(fd);}catch{}
  if(!renamed)try{io.unlinkSync(stage);}catch{}
 }
}

// This probe reads local order ownership only; it never calls a marketplace.
export function createInternalReadiness({path,secret,tenant,fetcher=fetch,now=Date.now,read=fs.readFileSync}){
 let pending,until=0,last=false;
 return async()=>{
  if(pending)return pending;
  if(now()<until)return last;
  pending=(async()=>{
   try{
    const signing=secret();
    if(!path||!signing||!tenant||JSON.parse(read(path,'utf8')).webhookSecret!==signing)return false;
    const raw=JSON.stringify({tenant_id:tenant,shop_id:'2313315754',order_id:'0'}),timestamp=String(now());
    const signature=createHmac('sha256',signing).update(timestamp+'.'+raw).digest('hex');
    const response=await fetcher('http://127.0.0.1:19921/internal/agent/order-owner',{method:'POST',redirect:'error',signal:AbortSignal.timeout(1500),headers:{'content-type':'application/json','x-yumaiduo-timestamp':timestamp,'x-yumaiduo-signature':signature},body:raw});
    if(!response.ok){await response.body?.cancel();return false;}
    const body=await response.json();
    return typeof body.owned==='boolean'&&secret()===signing&&JSON.parse(read(path,'utf8')).webhookSecret===signing;
   }catch{return false;}
  })().then(value=>{last=value;until=now()+(value?5000:1000);return value;}).finally(()=>{pending=undefined;});
  return pending;
 };
}
