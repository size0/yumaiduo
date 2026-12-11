// Read-only projection for the independent console. Never return provider credentials.
export async function consoleRecords(env){
  const capabilities=env.CUSTOMER_CAPABILITIES?.();
  if(!capabilities?.getRecords)throw Error('RECORDS_UNAVAILABLE');
  return capabilities.getRecords();
}
export async function consolePricing(env,action,args={}){
  const capabilities=env.CUSTOMER_CAPABILITIES?.();
  if(!capabilities?.pricing)throw Error('PRICING_UNAVAILABLE');
  return capabilities.pricing(action,args);
}
export function validCostInput(value){
  // platform/shop_id 只用于选择运行时身份（「全部店铺」合并列表），不属于成本契约本身。
  return value && typeof value==='object' && !Array.isArray(value)
    && Object.keys(value).every(k=>['order_id','mode','cost_cents','platform','shop_id'].includes(k))
    && (value.platform===undefined || ['xianyu','taobao','pinduoduo'].includes(value.platform))
    && (value.shop_id===undefined || (typeof value.shop_id==='string' && /^\d{1,32}$/.test(value.shop_id)))
    && typeof value.order_id==='string' && /^runtime:order:[a-f0-9]{64}$/.test(value.order_id)
    && (value.mode==='auto' && !('cost_cents' in value)
      || value.mode==='manual' && Number.isSafeInteger(value.cost_cents) && value.cost_cents>=0 && value.cost_cents<=1000000000);
}
export async function consoleSetCost(env,value){
  if(!validCostInput(value))throw Error('COST_INPUT_INVALID');
  const capabilities=env.CUSTOMER_CAPABILITIES?.();
  if(!capabilities?.setCost)throw Error('COST_UNAVAILABLE');
  return capabilities.setCost(value);
}
export async function consoleBootstrap(env){
  const capabilities=env.CUSTOMER_CAPABILITIES?.();
  const [configuration,snapshot,platform]=await Promise.allSettled([
    capabilities?.getConfig?capabilities.getConfig():Promise.resolve(null),
    capabilities?.getConsoleSnapshot?capabilities.getConsoleSnapshot():Promise.resolve(null),
    capabilities?.getPlatformConnection?capabilities.getPlatformConnection():Promise.resolve(null),
  ]);
  const cfg=configuration.status==='fulfilled'?configuration.value:null;
  const live=snapshot.status==='fulfilled'?snapshot.value:null;
  let endpoint='';try{endpoint=new URL(cfg?.endpoint||'https://api.deepseek.com/chat/completions').origin;}catch{}
  const state=live?.session?.state;
  const identity=live?.session?.identity;
  return {version:1,connected:!!cfg,config_writable:false,publication_enabled:false,
    platform_connection:platform.status==='fulfilled'?platform.value:null,
    model:{name:cfg?.model||'deepseek-flash',endpoint,credential_configured:!!(cfg?.api_key||env.DEEPSEEK_API_KEY)},
    quote_ttl_minutes:cfg?.quote_ttl_minutes||30,
    limits:{model_rounds:8,tool_calls:16,normal_seconds:75,probe_seconds:150},
    scope:identity?{platform:identity.platform,tenant_id:identity.tenant_id,shop_id:identity.shop_id,buyer_id:identity.buyer_id}:null,
    task:state?{id:state.task_id,revision:state.requirement_version,request:state.request,quote_status:state.quote?.status||null,human:live.session.human}:null,
    deliveries:(live?.commands||[]).slice(0,6).map(c=>({type:c.type,status:c.status})),
    tools:(live?.trace||[]).filter(t=>t.event?.type==='tool_end').slice(0,8).map(t=>({name:t.event.name,status:t.event.result?.status||'completed',at:t.at})),
    notices:[...(!cfg?['未连接运行配置；草稿编辑仍可使用。']:[]),...(snapshot.status==='rejected'?['试运行记录暂不可用。']:[])],
  };
}

export async function consoleBusinessSettings(env,action,args={}){const capabilities=env.CUSTOMER_CAPABILITIES?.();if(!capabilities?.businessSettings)throw Error('SETTINGS_UNAVAILABLE');return capabilities.businessSettings(action,args);}
export async function consoleShops(env){const capabilities=env.CUSTOMER_CAPABILITIES?.();if(!capabilities?.getShops)throw Error('SHOPS_UNAVAILABLE');return capabilities.getShops();}
