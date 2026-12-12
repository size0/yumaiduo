import {readOfficialShops} from './shops.mjs';
import {sendPurchaseCard} from './purchase-card.mjs';
import {uploadReplyImage} from './reply-image.mjs';
import {xianyuShopAllowed} from './xianyu-shops.mjs';

const digits = v => typeof v === 'string' && /^\d{1,64}$/.test(v);
const check = (yes, message) => { if (!yes) throw Error(message); };
export async function workbench(body, client, tenant, runtime) {
  check(body?.audience === 'commerce-workbench' && tenant && client, 'NOT_READY');
  const {action, shop, chat, peer} = body;
  const identity = {platform:'xianyu', tenant_id:tenant, shop_id:shop, chat_id:chat, buyer_id:peer};
  if (action === 'shops') {
    const rows = await readOfficialShops(client, tenant, true);
    return rows.filter(s => s.platform_enabled && s.im_enabled && xianyuShopAllowed({...identity, shop_id:s.shop_id}));
  }
  check(digits(shop) && xianyuShopAllowed(identity), 'SHOP_SCOPE');
  if (action === 'emojis') {
    const {emojis} = await client.im.getEmojiLibrary();
    return Object.fromEntries(emojis.filter(e => typeof e.alias === 'string' && typeof e.url === 'string')
      .map(e => [e.alias, e.url]));
  }
  if (action === 'sessions' || action === 'session_states' || action === 'products') {
    const page = body.page ?? 1;
    check(Number.isSafeInteger(page) && page > 0 && page <= 10000,'INVALID_PAGE');
    const query = {accountUnb:shop,page,pageSize:50};
    const data = action === 'products' ? await client.products.list({...query,itemStatus:0}) :
      await client.im.listSessions(query);
    check(Array.isArray(data?.items) && data.items.every(r => String(r.accountUnb) === shop), 'SHOP_SCOPE');
    if (action === 'session_states') {
      const states = {};
      for (let start=0; start<data.items.length; start+=5) {
        await Promise.all(data.items.slice(start,start+5).map(async s => {
          if (!s.orderId) {
            states[s.chatId] = {order:null, state:'待下单'};
            return;
          }
          try {
            const o = await client.orders.get(s.orderId);
            if (o.accountUnb !== shop || o.orderId !== s.orderId) return;
            const label = String(o.orderStatusText || '');
            const state = /退款中|退款处理中|售后中|待处理退款/.test(label) ? '退款中' :
              ({1:'待付款',2:'待发货',3:'已发货'})[o.orderStatus] || '';
            states[s.chatId] = {order:s.orderId, state, label, item:o.itemId};
          } catch { /* A missing order detail has no known filter state. */ }
        }));
      }
      return states;
    }
    return {items:data.items,total:data.total,page};
  }
  check(digits(chat), 'CHAT_REQUIRED');
  if (action === 'messages') {
    const query = {accountUnb:shop,chatId:chat,pageSize:50};
    if (body.beforeMs != null) {
      check(Number.isSafeInteger(body.beforeMs) && body.beforeMs>0,'INVALID_CURSOR');
      query.beforeMs=body.beforeMs;
    }
    const page = await client.im.listMessages(query);
    check(Array.isArray(page?.items) && page.items.every(m => m.accountUnb===shop && m.chatId===chat),'CHAT_SCOPE');
    return page;
  }
  check(digits(peer),'BUYER_REQUIRED');
  const address = {accountUnb:shop,chatId:chat,peerUnb:peer};
  if (action==='recall') {
    check(tenant==='107' && shop==='2221355156986' && typeof body.message==='string' && body.message.length>0 &&
      body.message.length<=200 && !body.message.startsWith('local-') && Number.isSafeInteger(body.sentAt) &&
      body.sentAt>0,'RECALL_SCOPE');
    const history=await client.im.listMessages({accountUnb:shop,chatId:chat,beforeMs:body.sentAt+1,pageSize:50});
    const m=history.items.find(m=>m.messageId===body.message && m.sentAtMs===body.sentAt);
    check(m?.accountUnb===shop && m.chatId===chat && m.peerUnb===peer && m.direction==='outbound' &&
      [1,2].includes(m.messageType),'RECALL_MESSAGE_MISMATCH');
    if (m.recalledAt) return {messageId:m.messageId,recalledAt:m.recalledAt};
    try {
      return await client.im.recallMessage({accountUnb:shop,chatId:chat,messageId:m.messageId});
    } catch(e) {
      if (e?.status===403) throw Error('RECALL_PERMISSION_REQUIRED');
      throw e;
    }
  }
  if (action === 'rates') {
    check(digits(body.order) && Number.isSafeInteger(body.at) && body.at>0,'ORDER_REQUIRED');
    const history = await client.im.listMessages({accountUnb:shop,chatId:chat,beforeMs:body.at+1,pageSize:50});
    check(history.items.some(m=>m.accountUnb===shop && m.chatId===chat && m.peerUnb===peer &&
      m.orderId===body.order && m.sentAtMs===body.at && m.messageType===26 && m.content==='我完成了评价'),'ORDER_SCOPE');
    const result = await client.orders.getRates(body.order);
    check(result.orderId === body.order, 'ORDER_SCOPE');
    return result.rates.filter(r=>r.accountUnb===shop && r.orderId===body.order)
      .map(r=>({role:r.raterRole, text:r.feedback}));
  }
  if (['order','manual_ship','manual_price','manual_cancel'].includes(action)) {
    check(digits(body.order),'ORDER_REQUIRED');
    const historical = action!=='manual_ship' && body.at != null;
    if (historical) {
      check(Number.isSafeInteger(body.at) && body.at>0,'INVALID_CURSOR');
      const history=await client.im.listMessages({accountUnb:shop,chatId:chat,beforeMs:body.at+1,pageSize:50});
      check(history.items.some(m=>m.accountUnb===shop && m.chatId===chat && m.peerUnb===peer &&
        m.orderId===body.order && m.messageType===26 && m.sentAtMs===body.at),'ORDER_SCOPE');
    } else {
      const session = await client.im.getSessionByOrder(body.order);
      check(session?.accountUnb===shop && session.chatId===chat && session.peerUnb===peer &&
        session.orderId===body.order,'ORDER_SCOPE');
    }
    const order = await client.orders.get(body.order);
    check(order?.accountUnb===shop && String(order.orderId)===body.order,'ORDER_SCOPE');
    const unpaid = order.orderStatus===1 && !order.payTime && !order.grouponPending && !order.rechargeOrder;
    if (action==='manual_cancel') {
      check(unpaid && body.confirmed===true && typeof body.reason==='string' && body.reason.trim() &&
        body.reason.length<=200,'CANCEL_NOT_ALLOWED');
      const result=await client.orders.cancel(body.order,{reason:body.reason.trim()});
      check(result?.ok===true,'CANCEL_UNCONFIRMED');
      return {ok:true};
    }
    if (action === 'manual_price') {
      check(unpaid, 'ORDER_NOT_EDITABLE');
      const transportFee=body.transportFee ?? (/^\d+$/.test(order.postFee)?Number(order.postFee):NaN);
      const priceFee=body.priceFee ?? (body.total-transportFee);
      check([priceFee,transportFee].every(n=>Number.isSafeInteger(n)&&n>=0) &&
        priceFee+transportFee>0 && priceFee+transportFee<=1e10,'INVALID_PRICE_OR_POSTAGE');
      const result = await client.orders.changePrice(body.order, {priceFee,transportFee});
      check(result?.ok===true,'PRICE_UNCONFIRMED');
      return {ok:true};
    }
    const canShip=shop==='2221355156986' && tenant==='107' && order.orderStatus===2 &&
      Number.isFinite(Date.parse(order.payTime)) && /^\d+$/.test(order.payment) &&
      Number(order.payment)>0 && !order.grouponPending && !order.rechargeOrder;
    if (action==='manual_ship') {
      check(canShip && body.confirmed===true && String(order.payment)===body.payment,'MANUAL_SHIP_ORDER_CHANGED');
      await client.orders.fakeShip(body.order);
      const after=await client.orders.get(body.order);
      check(after.accountUnb===shop && after.orderId===body.order && [3,4].includes(after.orderStatus),'SHIP_RESULT_UNCONFIRMED');
      return {shipped:true,status:after.orderStatusText};
    }
    return {number:body.order,title:order.productTitle || '闲鱼订单',status:order.orderStatusText || '',
      payment:order.payment,postFee:order.postFee,goods_id:order.itemId,canShip:!historical && canShip,canPrice:unpaid};
  }
  check(['handoff','send_text','send_image','send_item','desktop_reply'].includes(action),'UNKNOWN_ACTION');
  const recent = await client.im.listMessages({accountUnb:shop,chatId:chat,pageSize:1});
  const latest = recent?.items?.[0];
  check(latest?.accountUnb===shop && latest.chatId===chat && latest.peerUnb===peer,'BUYER_SCOPE');
  if (action==='desktop_reply') {
    check(shop==='2221355156986' && tenant==='107' && latest.direction==='inbound' &&
      latest.messageId===body.incoming && !latest.recalledAt && typeof body.text==='string' &&
      body.text.trim() && body.text.length<=2000 && /^[a-f0-9]{32}$/.test(body.operation),'DESKTOP_REPLY_STALE');
    return client.im.sendMessage({...address,text:body.text,idempotencyKey:body.operation});
  }
  if (action==='handoff') {
    check(typeof body.human==='boolean','INVALID_HANDOFF');
    return runtime('/internal/agent/handoff',{identity,human:body.human});
  }
  check(typeof body.operation==='string' && /^[a-f0-9]{32}$/.test(body.operation),'INVALID_OPERATION');
  if (action==='send_item') {
    check(shop==='2221355156986' && tenant==='107','READ_ONLY_SHOP');
    const result=await sendPurchaseCard({identity,payload:{goods_id:body.item}},client,async()=>{
      const hold=await runtime('/internal/agent/handoff',{identity,human:true});
      return {allowed:hold?.ok===true};
    });
    check(result.status==='succeeded',result.code);
    return {success:true,result:{msg_id:result.message_id}};
  }
  let image;
  if (action==='send_text') check(typeof body.text==='string' && body.text.trim() && body.text.length<=2000,'INVALID_TEXT');
  else image=await uploadReplyImage({accountUnb:shop,data:body.png},client,tenant);
  const hold=await runtime('/internal/agent/handoff',{identity,human:true});
  check(hold?.ok===true,'HANDOFF_UNCONFIRMED');
  const params={...address,idempotencyKey:body.operation};
  const receipt=action==='send_text'?await client.im.sendMessage({...params,text:body.text}):await client.im.sendImage({...params,...image});
  check(typeof receipt?.messageId==='string' && receipt.messageId && !receipt.messageId.startsWith('local-'),'DELIVERY_UNCONFIRMED');
  return {success:true,result:{msg_id:receipt.messageId}};
}
