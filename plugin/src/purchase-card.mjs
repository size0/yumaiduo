// Only the authenticated seller's official shareable snapshot may be sent.
// The card's display price never becomes a quote/payment/fulfilment fact.
import {trustedMessageId} from './execution-result.mjs';
export async function sendPurchaseCard(command,client,authorize){
  let attempted=false;
  try{
    const {identity:i,payload}=command,id=payload?.goods_id;
    if(i?.platform!=='xianyu'||typeof id!=='string'||! /^[1-9]\d{0,23}$/.test(id))return {status:'failed',code:'CARD_PRODUCT_REQUIRED'};
    let item;
    for(let page=1;page<=20;page++){
      const result=await client.im.listShareableItems({accountUnb:i.shop_id,chatId:i.chat_id,role:'own',queryWord:'',page,pageSize:20});
      if(result?.upstreamFailed!==false||!Array.isArray(result.items))return {status:'failed',code:'CARD_PRODUCT_LOOKUP_UNCONFIRMED'};
      item=result.items.find(row=>row.itemId===id);
      if(item)break;
      if(result.hasNextPage!==true)break;
    }
    if(!item||!['title','price','picUrl'].every(key=>typeof item[key]==='string'&&item[key].trim()))return {status:'failed',code:'CARD_OWN_PRODUCT_NOT_FOUND'};
    const pic=new URL(item.picUrl);
    if(pic.protocol!=='https:'||pic.username||pic.password)return {status:'failed',code:'CARD_PRODUCT_IMAGE_INVALID'};
    if((await authorize()).allowed!==true)return {status:'failed',code:'AGENT_AUTHORIZATION_CHANGED'};
    attempted=true;
    const result=await client.im.sendItem({accountUnb:i.shop_id,chatId:i.chat_id,peerUnb:i.buyer_id,itemId:id,title:item.title,price:item.price,picUrl:item.picUrl});
    const message_id=trustedMessageId(result);
    return message_id?{status:'succeeded',message_id}:{status:'unknown',code:'CARD_SEND_RESULT_UNCONFIRMED'};
  }catch{return {status:attempted?'unknown':'failed',code:attempted?'CARD_SEND_RESULT_UNCONFIRMED':'CARD_PRODUCT_PRECHECK_FAILED'};}
}
