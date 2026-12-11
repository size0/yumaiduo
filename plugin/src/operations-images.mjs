import {OperationsError} from './product-operations.mjs';
export async function uploadProductImage(body,client,tenant,verified) {
  const fail=code=>{throw new OperationsError(code);};
  if(verified!==true||!tenant||body?.tenant_id!==tenant||!client)
    throw new OperationsError('OPERATIONS_UNAUTHORIZED',403);
  if(!['middleware','web_personal','web_shop'].includes(body.channel))fail('INVALID_IMAGE_CHANNEL');
  if(typeof body.data!=='string'||body.data.length>7*1024*1024||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data))fail('INVALID_IMAGE_DATA');
  const data=Buffer.from(body.data,'base64');
  if(!data.length||data.length>5*1024*1024||data.toString('base64')!==body.data)fail('INVALID_IMAGE_SIZE');
  const png=data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpg=data[0]===255&&data[1]===216&&data[2]===255;
  const webp=data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP';
  if(!png&&!jpg&&!webp)fail('INVALID_IMAGE_FORMAT');
  const shop=await client.shops.get(body.shop_id);
  if(shop?.unb!==body.shop_id)throw new OperationsError('SHOP_SCOPE_MISMATCH',403);
  const args={accountUnb:body.shop_id,filename:png?'product.png':jpg?'product.jpg':'product.webp',
    contentType:png?'image/png':jpg?'image/jpeg':'image/webp',data};
  const result=await (body.channel==='middleware'?client.products.uploadImage(args):client.products.uploadImageWeb(args));
  if(body.channel==='middleware'){
    if(result?.mode!=='middleware'||typeof result.imageId!=='string'||!result.imageId)
      fail('IMAGE_RESPONSE_INVALID');
  }else{
    let url;try{url=new URL(result?.url);}catch{fail('IMAGE_RESPONSE_INVALID');}
    if(result.mode!=='web'||url.protocol!=='https:'||url.username||url.password||
      !(url.hostname==='alicdn.com'||url.hostname.endsWith('.alicdn.com'))||
      !['width','height'].every(k=>Number.isSafeInteger(result[k])&&result[k]>0))
      fail('IMAGE_RESPONSE_INVALID');
  }
  return result;
}
