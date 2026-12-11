// Explicit operator-owned rollout scopes, never inferred from an inbound message.
export function channelRoutes(env=process.env){
  const routes=JSON.parse(env.AGENT_CHANNEL_ROUTES||'[]');
  if(!Array.isArray(routes)||routes.length>100)throw Error('CHANNEL_ROUTES_INVALID');
  for(const r of routes){
    if(!r||!['taobao','pinduoduo'].includes(r.platform)||['tenant_id','shop_id','buyer_id'].some(k=>typeof r[k]!=='string'||!r[k]||r[k].length>200||/[\s\x00-\x1f]/.test(r[k])||(r[k].includes('*')&&!(k==='buyer_id'&&r[k]==='*'))))throw Error('CHANNEL_ROUTES_INVALID');
  }
  return routes;
}
export function channelIdentityAllowed(i,env=process.env){
  return !!i&&typeof i.buyer_id==='string'&&i.buyer_id.length>0&&i.buyer_id.length<=200&&!/[\s\x00-\x1f*]/.test(i.buyer_id)&&channelRoutes(env).some(r=>['platform','tenant_id','shop_id'].every(k=>i[k]===r[k])&&(r.buyer_id==='*'||i.buyer_id===r.buyer_id))
    &&typeof i.chat_id==='string'&&i.chat_id.length<=220&&!!i.chat_id&&!/[\x00-\x1f]/.test(i.chat_id);
}
