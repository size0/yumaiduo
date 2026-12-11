export const IMAGE_LIMITS={perMessage:4,perConversation:8,perImageBytes:800*1024,totalBytes:4*1024*1024,requestBytes:10*1024*1024,sourceBytes:10*1024*1024,maxEdge:2048};
export function isVisionModel(model){return ['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp'].includes(model);}
export function toContent(text,images=[]){return images.length?[...(text?[{type:'text',text}]:[]),...images.map(image=>({type:'image_url',image_url:{url:image.dataUrl,detail:'high'}}))]:text;}
function imageBytes(url){
  if(typeof url!=='string'||url.length>Math.ceil(IMAGE_LIMITS.perImageBytes/3)*4+40)return 0;
  const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);if(!match||match[2].length%4)return 0;
  let prefix;try{prefix=atob(match[2].slice(0,16));}catch{return 0;}
  const bytes=match[2].length/4*3-(match[2].endsWith('==')?2:match[2].endsWith('=')?1:0);
  const valid=match[1]==='png'?prefix.startsWith('\x89PNG\r\n\x1a\n'):match[1]==='jpeg'?prefix.startsWith('\xff\xd8\xff'):prefix.startsWith('RIFF')&&prefix.slice(8,12)==='WEBP';
  return valid&&bytes<=IMAGE_LIMITS.perImageBytes?bytes:0;
}
export function validateMessages(messages){
  if(!Array.isArray(messages)||!messages.length||messages.length>101)return '消息数量无效';
  let images=0,total=0;
  for(const message of messages){
    if(!message||!['user','assistant','system'].includes(message.role))return '消息角色无效';
    if(typeof message.content==='string'){if(message.content.length>50000)return '消息文本过长';continue;}
    if(message.role!=='user'||!Array.isArray(message.content)||!message.content.length||message.content.length>IMAGE_LIMITS.perMessage+1)return '图片只能放在买家消息中，每条最多4张';
    let count=0,texts=0;
    for(const part of message.content){
      if(part?.type==='text'&&typeof part.text==='string'&&part.text.length<=50000){if(++texts>1)return '每条消息仅允许一个文本块';continue;}
      if(part?.type!=='image_url'||!part.image_url||Object.keys(part.image_url).some(k=>!['url','detail'].includes(k))||part.image_url.detail&&!['low','high','auto'].includes(part.image_url.detail))return '图片消息格式无效';
      const bytes=imageBytes(part.image_url.url);if(!bytes)return '图片无效或超限，请使用 PNG、JPEG 或 WebP 图片重新上传';
      if(++count>IMAGE_LIMITS.perMessage||++images>IMAGE_LIMITS.perConversation)return '单条最多4张图片，上下文最多8张，请开启新题';total+=bytes;
    }
    if(total>IMAGE_LIMITS.totalBytes)return '上下文图片总量超过4MB，请开启新题';
  }
  return null;
}
export function hasImageContent(messages){return messages.some(m=>Array.isArray(m.content)&&m.content.some(p=>p.type==='image_url'));}
