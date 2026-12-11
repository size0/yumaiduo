// Observed Xianyu UI banners. PNM alone is not sufficient: actual buyer
// messages also use this suffix. Order facts retain their business handling.
export function platformNotice(identity,message){
 if(identity?.platform!=='xianyu'||message?.kind||message?.image||message?.image_url||message?.order_id)return null;
 if(typeof message.id!=='string'||typeof message.text!=='string')return null;
 const text=message.text.replace(/<[^>]*>/g,'').replace(/&nbsp;/gi,' ').replace(/[\s\u00a0]/g,'').replace(/？/g,'?');
 // Exact whole UI template only. Durable inbox/replay ids may lack PNM;
 // extra buyer questions, quoted text, images and order cards still pass.
 if(/^30分钟内回复能更快卖出哦[～~。！!]?开启不在线回复当你不在线时[,，]帮你回复$/.test(text))return 'xianyu_offline_reply_tip';
 if(!message.id.endsWith('.PNM'))return null;
 if(['未付款，买家关闭了订单','超时未付款，系统关闭了订单'].includes(message.text))return null;
 if(Number.isInteger(message.platform_message_type)&&![1,2].includes(message.platform_message_type))return 'xianyu_platform_template';
 if(/^(?:快给ta一个评价吧[～~]?|买家已确认收货[，,]交易成功|我完成了评价|期待你的评价)$/.test(text))return 'xianyu_transaction_banner';
 if(text==='不想宝贝被砍价?设置不砍价回复')return 'xianyu_no_bargain_tip';
 // This marketing template was observed in real inbound platform events.
 // Match the whole banner; buyer questions or quoted text with extra words
 // must continue to the dialogue rather than being swallowed by a keyword.
 if(/^卖出获\d{1,7}(?:\.\d{1,2})?g蚂蚁森林能量[，,]\d{1,5}(?:\.\d{1,2})?分钱兑好礼[，,]?去兑换[。！!]?$/i.test(text))return 'xianyu_forest_reward_tip';
 return null;
}
