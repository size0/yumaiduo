import {setTimeout as sleep} from 'node:timers/promises';
// Three delayed READ retries only. An uncertain external write is never repeated.
export async function settlementRead(read,{accept=()=>true,wait=sleep,delay=2500}={}){
 for(let attempt=0;attempt<=3;attempt++){
  try{const value=await read();if(accept(value)||attempt===3)return value;}
  catch(error){if(attempt===3||![404,502,503,504].includes(error?.status)&&!['ETIMEDOUT','ECONNRESET','E_XY_ORDER_NOT_FOUND'].includes(error?.code||error?.errorCode))throw error;}
  await wait(delay);
 }
}
