import {signedCall} from './backend.mjs';
const identity={platform:'xianyu',tenant_id:'107',shop_id:'2313315754',buyer_id:'2464035965',chat_id:'66050332180'};
export function remoteCapabilities(env,fetcher=fetch){
  const secret=env.YUMAIDUO_WEBHOOK_SECRET;
  const business=(action,args)=>signedCall(env.AGENT_BUSINESS_URL,'/internal/agent/business',{identity,action,args},secret,45000);
  return {fetcher,allowProbe:false,getConfig:()=>business('config',{}),liangpiao:(args,state)=>signedCall(env.AGENT_BUSINESS_URL,'/internal/agent/inquiry',{identity,args,state:{request:state.request}},secret,45000),
    recognizeImage:async(data,city)=>{
      const image=await signedCall(env.YUMAIDUO_PLUGIN_URL,'/internal/ticket-image/upload',{tenant_id:identity.tenant_id,accountUnb:identity.shop_id,data:data.split(',')[1]},secret,20000);
      const r=await business('recognize',{image_url:image.imageUrl,city_name:city});
      return {result:r.public_recognition};
    },
  };
}
