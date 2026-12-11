import {originalWebAssets} from './web-assets.mjs';
import {createBrowserAccess} from './console-browser-auth.mjs';
import {readCloudConnection,readCloudShops} from './console-platform.mjs';
import {readConsoleChannels,selectedConsoleIdentity} from './console-channels.mjs';
import {productOperations} from './console-operations.mjs';
// Cloud console: platform gateway or linked-browser session authorizes private APIs.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {createHmac} from 'node:crypto';
import {Readable} from 'node:stream';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {signedCall} from './runtime/backend.mjs';
import {trialIdentity} from './runtime/store.mjs';
import {consoleBootstrap,validCostInput} from './console.mjs';
import {validateMessages,IMAGE_LIMITS} from './public/message-content.js';
import {verifyConsoleGateway} from './console-auth.mjs';

const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"};
const json=(body,status=200,extra={})=>new Response(JSON.stringify(body),{status,headers:{...headers,...extra}});
const identity={...trialIdentity,chat_id:'66050332180'};
export function createConsoleHandler({env,assets,call=signedCall,platformFetch=fetch,ticketSessionFetch=fetch}){
  const recordsCache=new Map();
  const sessionKey=env.CONSOLE_SESSION_SECRET||env.TICKET_AGENT_PASSWORD;
  if(!sessionKey||sessionKey.length<16)throw Error('CONSOLE_SESSION_SECRET_REQUIRED');
  const origin=env.CONSOLE_ORIGIN||'https://wd.xdw0.cn',budgets=new Map(),active=new Set();
  const browserAccess=createBrowserAccess({secret:sessionKey,origin});
  const directAccess=env.CONSOLE_DIRECT_ACCESS==='true';
  const secret=async()=>JSON.parse(await readFile(env.YUMAIDUO_SECRET_FILE,'utf8')).webhookSecret;
  const invoke=async(path,body,timeout=15000)=>call('http://127.0.0.1:19921',path,body,await secret(),timeout);
  let connectionCache=null,connectionUntil=0;
  const connection=()=>{if(Date.now()>=connectionUntil){connectionUntil=Date.now()+10000;connectionCache=readCloudConnection(platformFetch,'http://127.0.0.1:4100');}return connectionCache;};
  let shopsCache=null,shopsUntil=0,shopsInflight=null,channelIdentities=new Map();
  const shops=()=>{
    if(shopsInflight)return shopsInflight;
    if(shopsCache&&Date.now()<shopsUntil)return Promise.resolve(shopsCache);
    shopsInflight=(async()=>{
      const result=await readCloudShops({call,secret:await secret(),identity,base:'http://127.0.0.1:4100',connection:await connection()});
      try{const channels=await readConsoleChannels(platformFetch,identity.tenant_id);channelIdentities=channels.identities;result.shops.push(...channels.shops);result.source='platform_directories';}
      catch{channelIdentities=new Map();result.channel_error='本机通道目录暂不可用，请刷新核查';}
      return result;
    })()
      .then(result=>{shopsCache=result;shopsUntil=Date.now()+10000;return result;})
      .finally(()=>{shopsInflight=null;});
    return shopsInflight;
  };
  const capabilities={getConfig:()=>invoke('/internal/agent/business',{identity,action:'config',args:{}},45000),getConsoleSnapshot:()=>invoke('/internal/agent/inspect',{identity}),getPlatformConnection:connection};
  const ticketAdminAuthenticated=async request=>{
    const ticketCookie=request.headers.get('cookie')||'';
    if(!ticketCookie)return false;
    try{
      const response=await ticketSessionFetch('http://127.0.0.1:8000/api/auth/admin/session',{headers:{cookie:ticketCookie},signal:AbortSignal.timeout(1500)});
      if(!response.ok)return false;
      const session=await response.json();
      return session?.authenticated===true&&session?.operator?.role==='admin';
    }catch{return false;}
  };
  return async request=>{
    const url=new URL(request.url);
    if(url.pathname==='/healthz'&&request.method==='GET')return json({ok:true,service:'agent-console'});
    let gatewayBody='';
    if(request.headers.has('x-agent-console-signature')){
      if(Number(request.headers.get('Content-Length'))>IMAGE_LIMITS.requestBytes)return json({error:'请求过大'},413);
      const reader=request.clone().body?.getReader();if(reader){const chunks=[];let size=0;while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>IMAGE_LIMITS.requestBytes){reader.cancel().catch(()=>{});return json({error:'请求过大'},413);}chunks.push(value);}gatewayBody=Buffer.concat(chunks).toString('utf8');}
    }
    const gatewayAuthenticated=request.headers.has('x-agent-console-signature')&&verifyConsoleGateway(await secret(),request,gatewayBody);
    if(request.headers.has('x-agent-console-signature')&&!gatewayAuthenticated)return json({error:'插件身份验证失败'},401);
    if(!gatewayAuthenticated&&(url.origin!==origin||request.headers.get('Origin')&&request.headers.get('Origin')!==origin||request.headers.get('Sec-Fetch-Site')==='cross-site'))return json({error:'禁止跨站访问'},403);
    const browserAuthenticated=!gatewayAuthenticated&&browserAccess.authenticated(request);
    if((browserAuthenticated||directAccess&&!gatewayAuthenticated)&&!['GET','HEAD'].includes(request.method)&&request.headers.get('Origin')!==origin)return json({error:'禁止跨站操作'},403);
    const browserRoute=url.pathname.match(/^\/agent-console\/api\/browser-session(?:\/(exchange|logout))?$/);
    if(browserRoute){
      if(request.method!=='POST')return json({error:'Method not allowed'},405);
      const action=browserRoute[1]||'issue';
      if(action==='issue'&&!gatewayAuthenticated)return json({error:'请先从鱼麦多插件连接独立工作台'},403);
      if(action!=='issue'&&request.headers.get('Origin')!==origin)return json({error:'禁止跨站连接'},403);
      if(!request.headers.get('Content-Type')?.startsWith('application/json'))return json({error:'需要 JSON 请求'},415);
      if(action==='logout')return json({ok:true},200,{'Set-Cookie':browserAccess.clearCookie()});
      const now=Date.now();for(const [id,item]of budgets)if(now-item.start>=60000)budgets.delete(id);
      const key='browser-connect:'+ (request.headers.get('X-Real-IP')||'local');
      const budget=budgets.get(key)||{start:now,count:0};budgets.set(key,budget);
      if(++budget.count>30)return json({error:'连接请求过于频繁，请稍后重试'},429);
      let input;try{
        const reader=request.body?.getReader(),chunks=[];let size=0;
        if(!reader)return json({error:'连接参数为空'},400);
        while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>1024){await reader.cancel();return json({error:'连接参数过大'},413);}chunks.push(part.value);}
        input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      }catch{return json({error:'连接参数无效'},400);}
      if(!input||typeof input!=='object'||Array.isArray(input))return json({error:'连接参数无效'},400);
      if(action==='issue'){
        if(Object.keys(input).some(key=>key!=='page'))return json({error:'不能指定其他店铺或买家'},400);
        try{return json(browserAccess.issue(input.page||'orders'));}catch{return json({error:'无法创建连接，请从插件重试'},400);}
      }
      if(Object.keys(input).some(key=>key!=='code'))return json({error:'连接参数无效'},400);
      const session=browserAccess.exchange(input.code);
      return session?json({ok:true,location:session.location},200,{'Set-Cookie':session.cookie}):json({error:'连接已失效或已使用，请从鱼麦多插件重新打开'},401);
    }
    if(url.pathname==='/agent-console'&&request.method==='GET')return new Response(null,{status:308,headers:{...headers,Location:'/agent-console/'}});
    if(assets[url.pathname]){
      if(!['GET','HEAD'].includes(request.method))return json({error:'Method not allowed'},405);
      const assetHeaders={...headers,'Content-Type':assets[url.pathname].type+'; charset=utf-8'};
      const operationsPage=['/agent-console/web/operations','/agent-console/web/operations.html'].includes(url.pathname);
      if(operationsPage)assetHeaders['Content-Security-Policy']=assetHeaders['Content-Security-Policy'].replace("style-src 'self'","style-src 'self' 'unsafe-inline'").replace("img-src 'self' data:","img-src 'self' data: blob: https:");
      const ticketEmbed=assets[url.pathname].type==='text/html'&&url.pathname.startsWith('/agent-console/web/')&&url.searchParams.get('ticket_embed')==='1';
      if(ticketEmbed){
        if(!await ticketAdminAuthenticated(request))return json({error:'出票系统管理员登录已失效，请重新登录后再打开闲鱼插件。'},401);
        assetHeaders['Set-Cookie']=browserAccess.issueTrusted();
        assetHeaders['Content-Security-Policy']=assetHeaders['Content-Security-Policy'].replace("frame-ancestors 'none'","frame-ancestors 'self'");
      }
      return new Response(request.method==='HEAD'?null:assets[url.pathname].body,{headers:assetHeaders});
    }
    const operations=url.pathname==='/agent-console/api/operations';
    const settings=url.pathname==='/agent-console/api/business-settings';
    const pricing=['/agent-console/api/pricing','/agent-console/api/pricing/preview'].includes(url.pathname);
    if(!operations&&!pricing&&!settings&&!['/agent-console/api/agent-prompt','/agent-console/api/model-test','/agent-console/api/shops','/agent-console/api/bootstrap','/agent-console/api/records','/agent-console/api/records/cost','/agent-console/api/records/bind','/agent-console/api/records/refresh','/agent-console/api/ticket-orders','/agent-console/api/manual-sessions','/agent-console/api/debug/turn'].includes(url.pathname))return json({error:'Not found'},404);
    if(url.pathname.endsWith('/agent-prompt')&&request.method!=='GET')return json({error:'Method not allowed'},405);
    if(url.pathname.endsWith('/model-test')&&request.method!=='POST')return json({error:'Method not allowed'},405);
    if(url.pathname.endsWith('/shops')&&request.method!=='GET')return json({error:'Method not allowed'},405);
    if(pricing&&(url.pathname.endsWith('/preview')?request.method!=='POST':!['GET','POST'].includes(request.method)))return json({error:'Method not allowed'},405);
    if((url.pathname.endsWith('/bootstrap')||url.pathname.endsWith('/records'))&&request.method!=='GET'||(url.pathname.endsWith('/turn')||url.pathname.endsWith('/records/cost')||url.pathname.endsWith('/records/bind')||url.pathname.endsWith('/records/refresh'))&&request.method!=='POST')return json({error:'Method not allowed'},405);
    if(!gatewayAuthenticated&&!browserAuthenticated&&!directAccess){
      if(url.pathname.endsWith('/bootstrap'))return json({...await consoleBootstrap({}),platform_connection:await connection(),access_mode:'public_preview',notices:['云端接口与浏览器访问授权分别管理；查看店铺前请完成浏览器授权。']});
      return json({error:'此浏览器尚未连接。请从鱼麦多插件点击“在浏览器打开”，无需另设账号密码。'},403);
    }
    // Reading pages must not consume the write/model budget. All pages and
    // browsers used to share 30 reads, so normal navigation blocked the UI.
    if(request.method!=='GET'){
      const now=Date.now(),key='writes:107:wanda-seat-autoquote';
      for(const [id,b] of budgets)if(now-b.start>=60000)budgets.delete(id);
      const budget=budgets.get(key)||{start:now,count:0};budgets.set(key,budget);
      if(++budget.count>30)return json({error:'操作过于频繁，请稍后重试'},429,{'Retry-After':String(Math.max(1,Math.ceil((budget.start+60000-now)/1000)))});
    }
    try{
      if(operations){const result=await productOperations(request,{shops,secret,fetcher:platformFetch});return json(result.value,result.status);}
      if(url.pathname.endsWith('/shops'))return json(await shops());
      if(url.pathname.endsWith('/records')&&request.method==='GET'&&url.searchParams.has('platform')&&!url.searchParams.has('tenant_id')&&!url.searchParams.has('shop_id')){
        const platform=url.searchParams.get('platform');if(url.searchParams.getAll('platform').length!==1||!['xianyu','taobao','pinduoduo'].includes(platform))throw Error('CONSOLE_SCOPE_REJECTED');
        const directory=await shops();const identities=platform==='xianyu'?directory.shops.filter(s=>s.platform==='xianyu'&&s.agent_trial).map(s=>s.shop_id===identity.shop_id?identity:{...identity,shop_id:s.shop_id,chat_id:'0'}):[...channelIdentities.values()].filter(i=>i.platform===platform);
        const values=await Promise.all(identities.map(i=>invoke('/internal/agent/records',{identity:i,shop_view:i!==identity||i.platform==='xianyu'},45000)));
        return json({quotes:values.flatMap(v=>v.quotes||[]),orders:values.flatMap(v=>v.orders||[]),scope:{platform,tenant_id:identity.tenant_id,shop_id:''},updated_at:new Date().toISOString()});
      }
      let selected=identity;
      if(['platform','tenant_id','shop_id'].some(k=>url.searchParams.has(k))){const directory=await shops();selected=selectedConsoleIdentity(url,directory.shops,channelIdentities,identity);}
      const shopView=selected!==identity;
      if(url.pathname.endsWith('/manual-sessions')&&request.method==='GET')return json(await invoke('/internal/agent/operator-sessions',{identity:selected,action:'read'}));
      const selectedCapabilities=shopView?{getConfig:()=>invoke('/internal/agent/business',{identity:selected,action:'config',args:{}},45000),getConsoleSnapshot:async()=>({session:{identity:selected}}),getPlatformConnection:connection}:capabilities;
      if(url.pathname.endsWith('/agent-prompt'))return json(await invoke('/internal/agent/prompt',{identity:selected}));
      if(url.pathname.endsWith('/bootstrap'))return json({...await consoleBootstrap({CUSTOMER_CAPABILITIES:()=>selectedCapabilities}),access_mode:gatewayAuthenticated?'plugin':directAccess?'direct':'browser'});
      if(url.pathname.endsWith('/ticket-orders')){
        // 用浏览器里的后台会话读取出票系统订单（只读）。结构做兼容探测。
        const cookie=request.headers.get('cookie')||'';
        if(!cookie)return json({error:'需要先登录出票系统后台'},401);
        const pages=Math.min(Math.max(Number(url.searchParams.get('pages')||3),1),8);
        const pickArray=value=>{
          if(Array.isArray(value))return value;
          if(!value||typeof value!=='object')return null;
          for(const key of ['orders','items','list','records','rows','data']){
            const found=pickArray(value[key]);
            if(found)return found;
          }
          return null;
        };
        let cursor=null, collected=[], sampleKeys=[];
        for(let i=0;i<pages;i++){
          // 出票系统的跨账号订单（管理员只读）：影院/座位/场次/影厅，用于自动匹配出票结果
          const target=new URL('http://127.0.0.1:8000/api/order/all-orders');
          target.searchParams.set('limit','2000');
          if(cursor)target.searchParams.set('cursor',cursor);
          const response=await fetch(target,{headers:{cookie},signal:AbortSignal.timeout(15000)});
          const text=await response.text().catch(()=> '');
          if(!response.ok)return json({error:'出票系统返回 '+response.status,detail:text.slice(0,300)},502);
          let page=null; try{page=JSON.parse(text);}catch{return json({error:'出票系统返回非 JSON',detail:text.slice(0,300)},502);}
          const list=pickArray(page);
          if(list===null)return json({error:'出票系统返回结构无法识别',keys:page&&typeof page==='object'?Object.keys(page):[],detail:text.slice(0,300)},200);
          if(!sampleKeys.length&&list.length&&list[0]&&typeof list[0]==='object')sampleKeys=Object.keys(list[0]);
          collected=collected.concat(list);
          cursor=(page&&(page.next_cursor||page.nextCursor))||null;
          if(!cursor)break;
        }
        return json({orders:collected,count:collected.length,sample_keys:sampleKeys});
      }
      if(url.pathname.endsWith('/records')){
        // 记录页数据量大（约 3.7MB / 23 秒），同店铺 15 秒内复用同一份结果。
        const view=url.searchParams.get('view')||'';
        const key=(selected.platform||'')+'|'+(selected.tenant_id||'')+'|'+(selected.shop_id||'')+'|'+view;
        const cached=recordsCache.get(key);
        if(cached&&Date.now()-cached.at<15000)return json(cached.value);
        const value=await invoke('/internal/agent/records',{identity:selected,shop_view:shopView||selected.platform==='xianyu',view},45000);
        recordsCache.set(key,{at:Date.now(),value});
        if(recordsCache.size>20)recordsCache.delete(recordsCache.keys().next().value);
        return json(value);
      }
      if(settings&&request.method==='GET')return json(await invoke('/internal/agent/settings',{identity:selected,action:'read'},45000));
      if(settings&&request.method!=='POST')return json({error:'Method not allowed'},405);
      if(pricing&&request.method==='GET')return json(await invoke('/internal/agent/pricing',{identity:selected,action:'read'},45000));
      if(!request.headers.get('Content-Type')?.startsWith('application/json'))return json({error:'需要 JSON 请求'},415);
      if(Number(request.headers.get('Content-Length'))>IMAGE_LIMITS.requestBytes)return json({error:'请求过大'},413);
      let size=0;const chunks=[],reader=request.body?.getReader();if(!reader)return json({error:'请求为空'},400);
      while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>IMAGE_LIMITS.requestBytes){await reader.cancel();return json({error:'请求过大'},413);}chunks.push(value);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return json({error:'JSON 无效'},400);}
      if(url.pathname.endsWith('/manual-sessions')){
        if(request.method!=='POST'||size>2048||!body||Object.keys(body).some(k=>!['session_scope','human'].includes(k))||! /^[a-f0-9]{64}$/.test(body.session_scope)||typeof body.human!=='boolean')return json({error:'人工接管参数无效'},400);
        return json(await invoke('/internal/agent/operator-sessions',{identity:selected,action:'handoff',session_scope:body.session_scope,human:body.human}));
      }
      if(url.pathname.endsWith('/model-test')){
        if(size>16384)return json({error:'模型连接参数过大'},413);
        const result=await invoke('/internal/agent/model-test',{identity:selected,args:body},25000);return json(result,result.ok===false?400:200);
      }
      if(settings){if(size>(body?.changes?.ticket_image_asset?8*1024*1024:256*1024))return json({error:'请求过大'},413);const result=await invoke('/internal/agent/settings',{identity:selected,action:'save',args:body},45000);return json(result,result.ok===false?(result.error==='SETTINGS_CONFLICT'?409:400):200);}
      if(pricing){
        if(size>1024*1024)return json({error:'请求过大'},413);
        const result=await invoke('/internal/agent/pricing',{identity:selected,action:url.pathname.endsWith('/preview')?'preview':'save',args:body},45000);
        return json(result,result.ok===false?(result.error==='PRICING_CONFLICT'?409:400):200);
      }
      if(url.pathname.endsWith('/records/candidates')){
        const buyer_id=url.searchParams.get('buyer_id')||'',chat_id=url.searchParams.get('chat_id')||'',shop_id=url.searchParams.get('shop_id')||'';
        if(!buyer_id||!chat_id)return json({quotes:[]});
        const identity={platform:selected.platform||'xianyu',tenant_id:String(selected.tenant_id||''),shop_id:String(shop_id||selected.shop_id||''),buyer_id:String(buyer_id),chat_id:String(chat_id)};
        try{return json(await invoke('/internal/agent/order-quotes',{identity},20000));}catch{return json({quotes:[]});}
      }
      if(url.pathname.endsWith('/records/refresh')){
        if(size>2048||!body||typeof body.order_id!=='string'||!/^runtime:order:[a-f0-9]{64}$/.test(body.order_id))
          return json({error:'刷新参数无效'},400);
        // 复用运行时已有的只读读单接口；身份必须与订单事实完全一致。
        const refreshShop=typeof body.shop_id==='string'&&/^\d{1,32}$/.test(body.shop_id)?body.shop_id:selected.shop_id;
        const identity={platform:selected.platform||'xianyu',tenant_id:String(selected.tenant_id||''),shop_id:String(refreshShop||''),buyer_id:String(body.buyer_id||''),chat_id:String(body.chat_id||'')};
        const result=await invoke('/internal/agent/order-refresh',{shop:{platform:selected.platform||'xianyu',tenant_id:selected.tenant_id,shop_id:String(refreshShop||'')},order_id:body.platform_order_id||''},45000);
        return json(result,result?.accepted===false?409:200);
      }
      if(url.pathname.endsWith('/records/bind')){
        if(size>8192)return json({error:'绑定参数过大'},400);
        // 订单可能属于同租户的另一个店铺（「全部店铺」合并列表），
        // 用行上的 shop_id 覆盖身份，否则运行时会报 BIND_ORDER_NOT_FOUND。
        const bindShop=typeof body.shop_id==='string'&&/^\d{1,32}$/.test(body.shop_id)?body.shop_id:'';
        const bindPlatform=['xianyu','taobao','pinduoduo'].includes(body.platform)?body.platform:selected.platform;
        const bindIdentity=(bindPlatform!==selected.platform||bindShop&&bindShop!==selected.shop_id)
          ?{...selected,platform:bindPlatform,shop_id:bindShop||selected.shop_id}:selected;
        const result=await invoke('/internal/agent/records/bind',{identity:bindIdentity,args:body},45000);
        return json(result,result?.ok===false?400:200);
      }
      if(url.pathname.endsWith('/records/cost')){
        if(size>4096||!validCostInput(body))return json({error:'成本参数无效'},400);
        const costShop=typeof body.shop_id==='string'&&/^\d{1,32}$/.test(body.shop_id)?body.shop_id:'';
        const costPlatform=['xianyu','taobao','pinduoduo'].includes(body.platform)?body.platform:selected.platform;
        const costIdentity=(costPlatform!==selected.platform||costShop&&costShop!==selected.shop_id)
          ?{...selected,platform:costPlatform,shop_id:costShop||selected.shop_id}:selected;
        // 运行时只接受 {order_id,mode,cost_cents}，身份字段不能带进 args。
        const costArgs={...body};delete costArgs.platform;delete costArgs.shop_id;
        return json(await invoke('/internal/agent/records/cost',{identity:costIdentity,shop_view:shopView||selected.platform==='xianyu',args:costArgs},45000));
      }
      if(!body||!/^[\w-]{1,80}$/.test(body.session_id||'')||validateMessages(body.messages)||body.messages.some(m=>m.role==='system')||body.messages.at(-1)?.role!=='user')return json({error:'调试消息无效'},400);
      const content=body.messages.at(-1).content,images=Array.isArray(content)?content.filter(v=>v.type==='image_url'):[];
      const text=typeof content==='string'?content:content.filter(v=>v.type==='text').map(v=>v.text).join('\n');
      if(images.length>1||text.length>8000||!text&&!images.length)return json({error:'每轮限一张图片和8000字文字'},400);
      // Browser contexts and model/tool arguments never enter this call. Runtime owns memory.
      const sessionId=createHmac('sha256',sessionKey).update('plugin:107:wanda-seat-autoquote:'+body.session_id).digest('hex');
      if(active.has(sessionId))return json({error:'这轮会话仍在处理中，不会重复提交'},409);
      active.add(sessionId);
      try{
        const result=await invoke('/internal/agent/preview',{session_id:sessionId,text,image:images[0]?.image_url.url},165000);
        if(!result.ok)throw Error('PREVIEW_FAILED');
        const state={request:result.ticket?.fields||{},quote:result.ticket?.quote||null,seat_map:result.ticket?.view?.map||null,pipeline:result.ticket?.provider==='LIANGPIAO'?'liangpiao':'wanda'};
        const events=[...(result.events||[]).filter(e=>e.type!=='delta').map(event=>({type:'agent_event',event})),{type:'state',context:{data:state}},{type:'delta',content:result.reply||''},{type:'run_end',status:'completed',delivery_status:'not_sent'}];
        return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{...headers,'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'}});
      }finally{active.delete(sessionId);}
    }catch(error){if(/^CONSOLE_SCOPE_/.test(error.message))return json({error:'店铺未授权或选择不完整，请从店铺管理重新选择'},403);const raw=String(error?.message||'');const code=raw.match(/[A-Z][A-Z0-9_]{3,90}/)?`（${raw}）`:'';return json({error:(url.pathname.endsWith('/shops')?'鱼麦多店铺接口暂不可用，请刷新重试':pricing?'报价配置服务暂不可用，请重新读取核对；不会自动重发保存':'调试服务暂不可用；不会自动重试，请检查执行记录')+code},502);}
  };
}
export async function startConsole(env=process.env){
  const assets={};
  for(const [path,file,type] of [['/agent-console/','agent-console/index.html','text/html'],...['business-settings.js','business-settings.css'].map(f=>['/agent-console/'+f,'agent-console/'+f,f.endsWith('.css')?'text/css':'text/javascript']),['/agent-console/pricing.js','agent-console/pricing.js','text/javascript'],['/agent-console/pricing.css','agent-console/pricing.css','text/css'],['/agent-console/legacy-rule-editor.css','agent-console/legacy-rule-editor.css','text/css'],['/agent-console/operations.js','agent-console/operations.js','text/javascript'],['/agent-console/operations.css','agent-console/operations.css','text/css'],['/agent-console/console.js','agent-console/console.js','text/javascript'],['/agent-console/console.css','agent-console/console.css','text/css'],['/agent-console/original-entry.js','agent-console/original-entry.js','text/javascript'],['/agent-console/plugin-sdk.js','agent-console/plugin-sdk.js','text/javascript'],...['images.js','message-content.js','seat-map.js'].map(f=>['/agent-console/'+f,f,'text/javascript'])])assets[path]={body:await readFile(new URL('public/'+file,import.meta.url),'utf8'),type};
  Object.assign(assets,await originalWebAssets());
  const handler=createConsoleHandler({env,assets}),origin=env.CONSOLE_ORIGIN||'https://wd.xdw0.cn';
  const server=http.createServer(async(req,res)=>{
    try{
      const options={method:req.method,headers:req.headers};if(!['GET','HEAD'].includes(req.method)){options.body=Readable.toWeb(req);options.duplex='half';}
      const response=await handler(new Request(new URL(req.url,origin),options));res.writeHead(response.status,Object.fromEntries(response.headers));if(response.body)Readable.fromWeb(response.body).on('error',()=>res.destroy()).pipe(res);else res.end();
    }catch{if(!res.headersSent)res.writeHead(500,headers);res.end('{"error":"CONSOLE_FAILED"}');}
  }).listen(Number(env.CONSOLE_PORT||19922),'127.0.0.1');
  process.once('SIGTERM',()=>server.close(()=>process.exit(0)));return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)startConsole().catch(()=>{console.error('Agent console startup failed: check credentials and assets');process.exitCode=1;});
