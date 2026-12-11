import {createCustomerAgentBridge} from './customer-agent-bridge.mjs';
import {serveAgentConsole} from './agent-console-ui.mjs';
import {uploadReplyImage} from './reply-image.mjs';
import {verifyWebhookSignature} from '../vendor/plugin-sdk-server/dist/index.js';

export async function serveUi(req, res, rawBody, backendUrl, client=null, tenant='', gateway=null) {
  const url = new URL(req.url, 'http://plugin.local');
  const path = url.pathname;
  if (path !== '/ui' && !path.startsWith('/ui/')) return false;
  if (/[\\%]/.test(req.url.split('?')[0]) || req.url.split('?')[0].includes('//') ||
      req.url.split('?')[0].split('/').some(part => part === '.' || part === '..')) {
    res.writeHead(400); res.end(); return true;
  }
  if (!gateway?.secret || !tenant ||
      req.headers['x-yumaiduo-plugin-id'] !== gateway.pluginId ||
      req.headers['x-yumaiduo-tenant-id'] !== tenant ||
      typeof req.headers['x-yumaiduo-timestamp'] !== 'string' ||
      typeof req.headers['x-yumaiduo-signature'] !== 'string' ||
      !verifyWebhookSignature({secret:gateway.secret,
        timestamp:req.headers['x-yumaiduo-timestamp'],
        signature:req.headers['x-yumaiduo-signature'],rawBody})) {
    res.writeHead(401, {'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify({error:'UI_GATEWAY_UNAUTHORIZED'}));
    return true;
  }
  if (path === '/ui') {
    res.writeHead(302, {location: '/ui/'}); res.end(); return true;
  }
  if(await serveAgentConsole(req,res,rawBody,tenant,gateway))return true;
  if (!['http://127.0.0.1:8801', 'http://127.0.0.1:8801/'].includes(backendUrl)) {
    res.writeHead(503); res.end(); return true;
  }
  const originalHeaders = {};
  for (const key of ['authorization', 'origin', 'x-ticket-admin-request', 'sec-fetch-site']) {
    if (typeof req.headers[key] === 'string') originalHeaders[key] = req.headers[key];
  }
  if(path==='/ui/api/agent-runtime/test'&&url.searchParams.get('tenant_id')==='107'&&url.searchParams.get('shop_id')==='2313315754'&&url.searchParams.get('platform')==='xianyu'){
    if(req.method!=='POST'){res.writeHead(405);res.end('{}');return true;}
    const checked=await fetch(new URL('/ui/api/admin-write-check'+url.search,backendUrl),{method:'POST',headers:{...originalHeaders,'content-type':'application/json'},body:rawBody,redirect:'error',signal:AbortSignal.timeout(10000)});
    if(checked.status!==200){res.writeHead(checked.status,{'content-type':'application/json',...(checked.headers.get('www-authenticate')?{'www-authenticate':checked.headers.get('www-authenticate')}:{})});res.end(Buffer.from(await checked.arrayBuffer()));return true;}
    await checked.body?.cancel();
    const bridge=createCustomerAgentBridge({secret:gateway.secret}),value=await bridge.request('/internal/agent/preview',JSON.parse(rawBody.toString('utf8')));
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return true;
  }
  if(path==='/ui/api/customer-agent'||path==='/ui/api/customer-agent/handoff'){
    if(tenant!=='107'||url.searchParams.get('tenant_id')!=='107'||url.searchParams.get('shop_id')!=='2313315754'||url.searchParams.get('platform')!=='xianyu'){
      res.writeHead(403);res.end('{}');return true;
    }
    const write=path.endsWith('/handoff');
    if(req.method!==(write?'POST':'GET')){res.writeHead(405);res.end('{}');return true;}
    const check=await fetch(new URL((write?'/ui/api/admin-write-check':'/ui/api/agent-runtime')+url.search,backendUrl),{method:write?'POST':'GET',headers:{...originalHeaders,'content-type':'application/json'},...(write?{body:rawBody}:{}),redirect:'error',signal:AbortSignal.timeout(10000)});
    if(check.status!==200){res.writeHead(check.status,{'content-type':'application/json',...(check.headers.get('www-authenticate')?{'www-authenticate':check.headers.get('www-authenticate')}:{})});res.end(Buffer.from(await check.arrayBuffer()));return true;}
    await check.body?.cancel();
    const bridge=createCustomerAgentBridge({secret:gateway.secret});
    const input=write?JSON.parse(rawBody.toString('utf8')):{};
    const value=await bridge.request(write?'/internal/agent/handoff':'/internal/agent/sessions',write?{identity:{platform:'xianyu',tenant_id:'107',shop_id:'2313315754',buyer_id:'2464035965',chat_id:input.chat_id},human:input.human}:{});
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return true;
  }
  const editable = ['/ui/api/agent-runtime', '/ui/api/assistant', '/ui/api/rules', '/ui/api/model-test', '/ui/api/settings', '/ui/api/shops', '/ui/api/shops/auto-send', '/ui/api/templates', '/ui/api/qa'].includes(path);
  if (path === '/ui/api/settings/reprice-image' && req.method === 'POST') {
    // This operation runs inside Node; never let the gateway signature alone authorize it.
    const checked = await fetch(new URL('/ui/api/admin-write-check?tenant_id=' + encodeURIComponent(tenant), backendUrl), {
      method:'POST', headers:{...originalHeaders, 'content-type':'application/json'},
      body:rawBody, signal:AbortSignal.timeout(10000), redirect:'manual',
    });
    if (checked.status !== 200) {
      const deniedHeaders = {'content-type':'application/json','cache-control':'no-store'};
      if (checked.status === 401 && checked.headers.get('www-authenticate'))
        deniedHeaders['www-authenticate'] = checked.headers.get('www-authenticate');
      res.writeHead(checked.status, deniedHeaders);
      res.end(Buffer.from(await checked.arrayBuffer())); return true;
    }
    try {
      const image=await uploadReplyImage(JSON.parse(rawBody.toString('utf8')),client,tenant);
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
      res.end(JSON.stringify(image));
    } catch(error) {
      res.writeHead(400,{'content-type':'application/json'});
      res.end(JSON.stringify({detail:error.message}));
    }
    return true;
  }
  const modelSettings = /^\/ui\/api\/model-connection\/(test|models|save)$/.test(path);
  const agentRuntimeTest = path === '/ui/api/agent-runtime/test';
  const purchaseReview = ['/ui/api/agent-runtime/purchase-review','/ui/api/agent-runtime/order-handoff','/ui/api/agent-runtime/order-reprice'].includes(path);
  const preview = purchaseReview || agentRuntimeTest || ['/ui/api/pricing-preview', '/ui/api/settings/preview', '/ui/api/model-test', '/ui/api/config-push'].includes(path) || /^\/ui\/api\/preview\/[a-z-]+$/.test(path);
  const prepare = path === '/ui/api/fulfillment/prepare';
  const operations = path === '/ui/api/operations';
  const review = /^\/ui\/api\/fulfillment\/[a-zA-Z0-9-]+\/(review|delivery-review)$/.test(path);
  const humanAction = /^\/ui\/api\/fulfillment\/[a-zA-Z0-9-]+\/(approve|execute|deliver|approve-and-execute)$/.test(path);
  const aftersalesRead = /^\/ui\/api\/fulfillment\/[a-zA-Z0-9-]+\/aftersales$/.test(path);
  const aftersalesWrite = /^\/ui\/api\/fulfillment\/[a-zA-Z0-9-]+\/aftersales\/(cancel|urge|refund)$/.test(path);
  const pairing = /^\/ui\/api\/channel-pairings\/pair1_[a-f0-9]{32}(\/approve)?$/.test(path);
  if (path.startsWith('/ui/api/channels/') || path.startsWith('/ui/api/v1/')) {
    res.writeHead(404); res.end(); return true;
  }
  const api = pairing || operations || editable || aftersalesRead || aftersalesWrite || modelSettings || preview || prepare || review || humanAction || ['/ui/api/quotes', '/ui/api/orders', '/ui/api/channel-bindings', '/ui/api/fulfillment/context'].includes(path);
  if (!(req.method === 'GET' || ((pairing || operations || modelSettings || preview || prepare || humanAction || aftersalesWrite) && req.method === 'POST') || (editable && req.method === 'PUT'))) {
    res.writeHead(405); res.end(); return true;
  }
  const upstream = await fetch(new URL(path + url.search, backendUrl), {
    method: req.method,
    headers: {...originalHeaders, ...(api ? {'content-type': 'application/json', ...(aftersalesWrite ? {'x-v5-aftersales-token':req.headers['x-v5-aftersales-token'] || ''} : {})} : {})},
    body: ['PUT','POST'].includes(req.method) ? rawBody : undefined,
    signal: AbortSignal.timeout(agentRuntimeTest?85000:purchaseReview?60000:modelSettings?30000:10000), redirect: 'manual',
  });
  const headers = {'content-type': upstream.headers.get('content-type') || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'};
  if (upstream.status === 401 && upstream.headers.get('www-authenticate')) {
    headers['www-authenticate'] = upstream.headers.get('www-authenticate');
  }
  res.writeHead(upstream.status, headers);
  res.end(Buffer.from(await upstream.arrayBuffer()));
  return true;
}
