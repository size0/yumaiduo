// There is no outbound webhook. Query the supported SDK history immediately
// before sending, and let the Runtime compare real acknowledged message IDs.
export async function deferForHuman(command,seconds,client,request){
 if(!Number.isInteger(seconds)||seconds<=0)return null;
 let observations,complete=false,unavailable=false;
 try{
  const i=command.identity,page=await client.im.listMessages({accountUnb:i.shop_id,chatId:i.chat_id,pageSize:100});
  if(!Array.isArray(page?.items)||page.items.length>100)throw Error('HISTORY_UNVERIFIED');
  observations=page.items.map(m=>({messageId:m.messageId,accountUnb:m.accountUnb,chatId:m.chatId,peerUnb:m.peerUnb,direction:m.direction,sentAtMs:m.sentAtMs}));
  complete=page.items.length<100||page.items.some(m=>Number.isSafeInteger(m.sentAtMs)&&m.sentAtMs<=Date.now()-seconds*1000);
 }catch{unavailable=true;}
 const result=await request('/internal/agent/human-pause',{id:command.id,...(unavailable?{unavailable:true}:{observations,complete})});
 if(result.deferred)return {status:'deferred',code:'HUMAN_REPLY_WAIT',until:result.until};
 return result.allowed===true?null:{status:'failed',code:'HUMAN_PAUSE_AUTHORIZATION_REJECTED'};
}
