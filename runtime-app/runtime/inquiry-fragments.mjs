import {platformNotice} from './platform-notice.mjs';
export const textOnly=m=>!m.kind&&!m.image_url&&!m.order_id&&typeof m.text==='string'&&!platformNotice({platform:'xianyu'},m);
export const catchUpPlatform=platform=>['xianyu','pinduoduo','taobao'].includes(platform);
export function catchUpText(message,standalone){
  if(!textOnly(message)||message.origin||message.purchase_context||standalone(message))return false;
  const text=message.text.trim();
  if(!text||text.length>160)return false;
  if(/退款|退票|退改|取消|关闭|客服|人工|付款|支付|下单|拍下|改价|出票|发货|签收|取票|售后|锁座|不要了|等一下|等等/.test(text))return false;
  return !/^(?:[A-Z]|行|好+|好[的啊呀吧]|是|对|确定|确认|可以|要|买|ok|嗯+|收到|同意|没问题)[！!。\s]*$/i.test(text);
}
