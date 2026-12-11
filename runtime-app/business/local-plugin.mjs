import {createHmac} from 'node:crypto';

// Transport scope, not language/intent rules. Never accepted from model arguments.
export const TRIAL = Object.freeze({tenant_id:'107',shop_id:'2313315754',buyer_id:'2464035965',chat_id:'66050332180'});
export function createLocalPlugin(env, fetcher=fetch){
  const base=new URL(env.YUMAIDUO_PLUGIN_URL);
  if(base.origin!=='http://127.0.0.1:14100'||base.pathname!=='/'||base.search||base.hash||base.username||base.password)throw Error('只允许本地14100 SSH隧道');
  if(env.YUMAIDUO_TENANT_ID!==TRIAL.tenant_id||env.YUMAIDUO_SHOP_ID!==TRIAL.shop_id||!env.YUMAIDUO_WEBHOOK_SECRET)throw Error('测试店铺或签名配置不完整');
  async function read(path,body){
    const raw=JSON.stringify(body),timestamp=String(Date.now());
    const response=await fetcher(new URL(path,base),{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-Yumaiduo-Timestamp':timestamp,'X-Yumaiduo-Signature':createHmac('sha256',env.YUMAIDUO_WEBHOOK_SECRET).update(timestamp+'.'+raw).digest('hex')},body:raw});
    if(!response.ok){await response.body?.cancel();throw Error('插件只读请求失败 HTTP '+response.status);}
    return JSON.parse(await boundedText(response,2*1024*1024));
  }
  return {
    async messages(){
      const rows=await read('/internal/messages/read',TRIAL);
      if(!Array.isArray(rows))throw Error('消息返回格式错误');
      if(rows.some(r=>String(r.accountUnb)!==TRIAL.shop_id||String(r.chatId)!==TRIAL.chat_id||String(r.peerUnb)!==TRIAL.buyer_id))throw Error('消息身份不属于试运行范围');
      return rows.filter(r=>r.direction==='inbound'&&String(r.senderUnb)===TRIAL.buyer_id&&!r.recalledAt).map(r=>{
        if(typeof r.messageId!=='string'||!r.messageId||!Number.isFinite(r.sentAtMs))throw Error('消息缺少原生ID或时间');
        return {id:r.messageId,time:r.sentAtMs,text:typeof r.content==='string'?r.content:'',images:Array.isArray(r.imageUrls)?r.imageUrls:[]};
      }).sort((a,b)=>a.time-b.time);
    },
    async order(id){
      if(!/^\d{1,64}$/.test(id||''))throw Error('订单号格式错误');
      const d=await read('/internal/orders/read',{tenant_id:TRIAL.tenant_id,account_unb:TRIAL.shop_id,buyer_id:TRIAL.buyer_id,order_id:id});
      if(String(d.orderId)!==id||String(d.accountUnb)!==TRIAL.shop_id||String(d.tenantId)!==TRIAL.tenant_id||String(d.buyerId)!==TRIAL.buyer_id||d.buyerVerified!==true)throw Error('订单身份未核实');
      if(!Number.isInteger(d.orderStatus)||!/^\d{1,12}$/.test(String(d.payment)))throw Error('订单事实格式错误');
      return {order_id:id,buyer_id:TRIAL.buyer_id,status_code:d.orderStatus,amount_cents:Number(d.payment),paid_at:d.payTime||null,observed_at:d.observedAt,source:'yumaiduo.orders.get',write_enabled:false};
    }
  };
}
export async function boundedText(response,max){
  const reader=response.body.getReader();let size=0;const chunks=[];
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>max)throw Error('响应超出大小限制');chunks.push(Buffer.from(value));}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  return Buffer.concat(chunks).toString('utf8');
}
export async function imageContent(url,fetcher=fetch,platform='xianyu'){
  const u=new URL(url);
  const hosts={xianyu:['img.alicdn.com'],taobao:['img.alicdn.com'],pinduoduo:['chat-img.pddugc.com']};
  if(u.protocol!=='https:'||!hosts[platform]?.includes(u.hostname)||u.port||u.username||u.password)throw Error('图片地址不在允许的来源内');
  const r=await fetcher(u,{redirect:'error',signal:AbortSignal.timeout(15000)});
  const mime=r.headers.get('content-type')?.split(';')[0];
  if(!r.ok||!['image/png','image/jpeg','image/webp'].includes(mime)){await r.body?.cancel();throw Error('图片下载失败或格式不支持');}
  const reader=r.body.getReader();let size=0;const chunks=[];
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>5*1024*1024)throw Error('图片过大');chunks.push(Buffer.from(value));}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  return {type:'image_url',image_url:{url:`data:${mime};base64,${Buffer.concat(chunks).toString('base64')}`}};
}
export function shadowFetch(fetcher=fetch){
  return (url,init={})=>{
    const u=new URL(url),method=init.method||'GET';
    const allowed=u.origin==='https://api.deepseek.com'&&u.pathname==='/chat/completions'&&method==='POST'||u.origin==='https://wd.xdw0.cn'&&(method==='GET'&&['/api/cinema/wanda-lookup','/api/showtime/by-cinema','/api/showtime/seats'].includes(u.pathname)||method==='POST'&&u.pathname==='/api/order/match');
    if(!allowed)throw Error('LOCAL_SHADOW_WRITE_BLOCKED：联调禁止发送、探针、改价及采购');
    return fetcher(url,{...init,redirect:'error'});
  };
}
