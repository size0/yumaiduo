// Called only after the original fish-platform UI signature verification.
import {consoleGatewayHeaders} from './console-auth.mjs';
const files=new Set(["web/transaction-pages.js","web/account-assistant.css","web/admin-client.js","web/agent-pages.js","web/agent-settings.js","web/app.js","web/channel-pairing.js","web/components-inline.css","web/components.html","web/config-inline.css","web/config.css","web/config.html","web/config.js","web/creative-settings-controller.js","web/generated-image-cache.js","web/index-inline.css","web/index.html","web/operations-auto.js","web/operations-compass.js","web/operations-inline.css","web/operations-publish-v2.css","web/operations-publish-v2.js","web/operations-publish-v3.js","web/operations-select.js","web/operations-workspace.css","web/operations.css","web/operations.html","web/operations.js","web/orders-inline.css","web/orders.css","web/orders.html","web/orders.js","web/platform-context.css","web/platform-context.js","web/poster-gallery.css","web/poster-gallery.js","web/qa-inline.css","web/qa.css","web/qa.html","web/qa.js","web/quotes-inline.css","web/quotes.html","web/quotes.js","web/record-filters.js","web/rules-inline.css","web/rules.css","web/rules.html","web/rules.js","web/runtime-adapter.css","web/runtime-adapter.js","web/settings-schema.json","web/shop-push.js","web/shops-inline.css","web/shops.html","web/shops.js","web/style.css","web/theme.js","web/ui.css","web/ui.js","web/shops","web/assistant","web/replies","web/qa","web/rules","web/quotes","web/orders","web/operations","web/features","web/config","original-entry.js",'business-settings.js','business-settings.css','pricing.js','pricing.css','legacy-rule-editor.css','operations.js','operations.css','console.js','console.css','images.js','message-content.js','seat-map.js','plugin-sdk.js']);
export async function serveAgentConsole(req,res,rawBody,tenant,gateway,fetcher=fetch){
  if(tenant!=='107')return false;
  const url=new URL(req.url,'http://plugin.local');
  if(url.searchParams.get('shop_id')&&url.searchParams.get('shop_id')!=='2313315754')return false;
  if(url.searchParams.get('shop_id')==='2313315754'&&['/ui/orders','/ui/orders.html','/ui/quotes','/ui/quotes.html'].includes(url.pathname)){
    if(req.method!=='GET'){res.writeHead(405);res.end();return true;}
    const view=url.pathname.includes('quotes')?'quotes':'orders';
    res.writeHead(302,{location:'/ui/?shop_id=2313315754&view='+view+'#operations','cache-control':'no-store'});res.end();return true;
  }
  const suffix=url.pathname.slice('/ui/'.length);
  if(!['',...files,'api/agent-prompt','api/model-test','api/shops','api/browser-session','api/business-settings','api/bootstrap','api/records','api/records/cost','api/pricing','api/pricing/preview','api/debug/turn'].includes(suffix))return false;
  const expected=['api/model-test','api/browser-session','api/debug/turn','api/records/cost','api/pricing/preview'].includes(suffix)?'POST':'GET';
  if(!(['api/pricing','api/business-settings'].includes(suffix)&&['GET','POST'].includes(req.method))&&req.method!==expected&&!(expected==='GET'&&req.method==='HEAD')){res.writeHead(405);res.end();return true;}
  const path='/agent-console/'+suffix,body=['POST'].includes(req.method)?rawBody.toString('utf8'):'';
  const headers=consoleGatewayHeaders(gateway.secret,{method:req.method,path,body});
  if(body)headers['Content-Type']='application/json';
  const upstream=await fetcher('http://127.0.0.1:19922'+path,{method:req.method,headers,...(body?{body}:{}),redirect:'error',signal:AbortSignal.timeout(suffix==='api/debug/turn'?175000:45000)});
  // The platform gateway supplies iframe CSP; do not forward standalone frame restrictions.
  res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')||'application/octet-stream','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(Buffer.from(await upstream.arrayBuffer()));return true;
}
