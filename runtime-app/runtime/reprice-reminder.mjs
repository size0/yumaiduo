// A plain reminder carries no new terms. Other authorization checks still run.
export function sameRepriceReminder(message,command,source,{allowAcknowledgement=false,allowConfirmedFollowup=false}={}){
 const text=String(message?.text||'').normalize('NFKC').trim().replace(/[?？。！!]+$/u,'');
 const confirmedFollowup=allowConfirmedFollowup&&command.type==='reprice'&&command.identity?.platform==='xianyu'&&
  command.identity.shop_id==='2313315754'&&source?.id===command.confirmation_message_id&&!source?.origin&&
  (!source?.kind||source.kind==='submitted_order')&&(!source?.order_id||source.order_id===command.order_id)&&
  /^(?:可以|确认|好的|好|对|嗯|收到|OK|ok|改好了吗|改价了吗|改好没|多少钱|可以付款了吗|能付款了吗)$/u.test(text);
 const acknowledgement=allowAcknowledgement&&source?.kind==='submitted_order'&&!source.origin
  &&source.text==='我已拍下，待付款'&&source.order_id===command.order_id
  &&['好了','好','好的','对','嗯','收到','OK','ok'].includes(message?.text?.trim());
 if(!message||message.kind||message.origin||message.direction&& !['incoming','inbound'].includes(message.direction)||message.sender&&message.sender!=='buyer'||message.image||message.image_url||message.images?.length
  ||message.order_id&&message.order_id!==command.order_id||!acknowledgement&&!confirmedFollowup&&!['改','改价','改一下价','帮我改价','麻烦改价'].includes(message.text?.trim()))return false;
 const item=message.product_context?.item_id,original=source?.product_context?.item_id;
 if(item&&item!==original)return false;
 return command.type!=='ship'&&typeof command.order_id==='string'&&!!command.order_id;
}
