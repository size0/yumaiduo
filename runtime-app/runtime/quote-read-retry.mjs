const transient=error=>[500,502,503,504].includes(error.status||error.http_status||error.diagnostic?.http_status)||['TIMEOUT','ETIMEDOUT','ECONNRESET','FETCH_FAILED','UPSTREAM_TIMEOUT','TICKET_CONNECTION_FAILED'].includes(error.code);
// Only callers of read-only inventory/preview endpoints use this helper.
export async function quoteReadOnce(read,{signal,onRetry=()=>{}}={}){
 try{return await read();}catch(error){
  signal?.throwIfAborted();
  if(!transient(error))throw error;
  onRetry(error);
  return await read();
 }
}
