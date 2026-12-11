import {setTimeout as sleep} from 'node:timers/promises';
// Only callers doing an order read may use this. No write/claim/reprice retry.
export async function readWithRecovery(read,signal,{retries=1,delay=0,wait=sleep}={}){
 for(let attempt=0;attempt<=retries;attempt++){
  signal?.throwIfAborted();
  try{return await read();}catch(error){
   if(attempt===retries||signal?.aborted||!['INTERNAL_HTTP_404','INTERNAL_HTTP_502','INTERNAL_HTTP_503','INTERNAL_HTTP_504','INTERNAL_REQUEST_FAILED'].includes(error?.code))throw error;
   if(delay)await wait(delay,undefined,{signal});
  }
 }
}
