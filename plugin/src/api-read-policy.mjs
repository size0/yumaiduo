import {AsyncLocalStorage} from 'node:async_hooks';

// Never queue financial actions behind discovery, or cache order/payment facts.
export function createApiReadPolicy({fetcher=fetch,now=Date.now,report=value=>console.info('plugin api counters',JSON.stringify(value))}={}){
 const scope=new AsyncLocalStorage();
 let window=now(),historyUsed=0,historyUntil=0,counts=new Map(),sourceCounts=new Map(),directory;
 const callerModules=new Set(['buyer-profile.mjs','shops.mjs','order-event.mjs','manual-order-sync.mjs','message-history.mjs','human-pause.mjs','operations-executor.mjs','operations-web.mjs','operations-images.mjs','operations-publish.mjs','product-operations.mjs','wanda-shipment.mjs','ticket-delivery.mjs','customer-agent-bridge.mjs']);
 function caller(){for(const line of String(new Error().stack||'').split('\n')){const name=/\/([^/():]+\.mjs):\d+:\d+/.exec(line)?.[1];if(callerModules.has(name))return name;}return 'other';}
  let cooldownLevel=0,readProbe=false;
  const minRetryMs=60000,maxRetryMs=3600000;
 const keyFor=(method,path)=>`${method} ${path.replace(/\/\d+(?=\/|$)/g,'/:id').replace(/\?.*$/,'')}`;
 function rotate(){if(now()-window>=60000){if(counts.size)report(snapshot());window=now();historyUsed=0;counts=new Map();sourceCounts=new Map();}}
 function count(key){counts.set(key,(counts.get(key)||0)+1);}
 function snapshot(){return {window_started_at:window,elapsed_ms:now()-window,history_reads:historyUsed,history_cooldown_ms:Math.max(0,historyUntil-now()),counts:Object.fromEntries(counts),source_counts:Object.fromEntries(sourceCounts)};}
 function deferred(ms){const error=Error('BACKGROUND_ORDER_READ_DEFERRED');error.code='BACKGROUND_ORDER_READ_DEFERRED';error.retryAfterMs=ms;return error;}
 function startCooldown(response, probe) {
  const current = now();
  if (!probe && historyUntil > current) return;
  const header = response.headers.get('retry-after');
  const seconds = Number(header);
  const requestedDelay = header !== null && Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1000 : Date.parse(header) - current;
  const delay = Math.max(minRetryMs * 2 ** Math.min(cooldownLevel, 6), Number.isFinite(requestedDelay) ? requestedDelay : 0);
  cooldownLevel++;
  historyUntil = current + Math.min(maxRetryMs, delay);
 }
 async function send(url,options,kind,route){
  rotate();
  const read = route.startsWith('GET ');
  const current = now();
  if (read && (historyUntil > current || readProbe)) {
   count(`${kind} ${route} cooldown_deferred`);
   throw deferred(Math.max(1000, historyUntil - current));
  }
  if (kind === 'history') {
   if (historyUsed >= 30) throw deferred(Math.max(1000, 60000 - (current - window)));
   historyUsed++;
  }
  const probe = read && cooldownLevel > 0;
  if (probe) readProbe = true;
  count(`${kind} ${route} attempted`);
  const source=caller()+' '+route;sourceCounts.set(source,(sourceCounts.get(source)||0)+1);
  try {
   const response = await fetcher(url,options);
   count(`${kind} ${route} status_${response.status}`);
   if (response.status === 429) startCooldown(response, probe);
   else if (probe && response.ok) {
    cooldownLevel = 0;
    historyUntil = 0;
   } else if (probe) historyUntil = now() + minRetryMs;
   return response;
  } catch (error) {
   count(`${kind} ${route} transport_error`);
   if (probe) historyUntil = now() + minRetryMs;
   throw error;
  } finally {
   if (probe) readProbe = false;
  }
 }
 return {run:(kind,fn)=>scope.run(kind,fn),snapshot,
  async fetch(url,options={}){
   const parsed=new URL(url),method=(options.method||'GET').toUpperCase(),kind=scope.getStore()||'live';
   const route=keyFor(method,parsed.pathname);
   // The directory endpoint opts into the one-minute display cache.
   // Live permission reads bypass it and share the upstream cooldown.
   if(kind==='directory'&&method==='GET'&&parsed.pathname==='/api/v1/plugin/shops'&&!parsed.search){
    if(directory&&(directory.pending||now()<directory.until)){count('directory cache_hit');return (await directory.promise).clone();}
    const entry={pending:true,until:0};
    entry.promise=send(url,options,kind,route).then(response=>{
     entry.pending=false;if(!response.ok){if(directory===entry)directory=undefined;}else entry.until=now()+60000;
     return response;
    },error=>{if(directory===entry)directory=undefined;throw error;});directory=entry;
    return (await entry.promise).clone();
   }
   return send(url,options,kind,route);
  }
 };
}
