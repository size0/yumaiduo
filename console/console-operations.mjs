import {signedHeaders} from './runtime/backend.mjs';

// Human product operations use the full authorized directory, not Agent buyer scope.
export async function productOperations(request,{shops,secret,fetcher=fetch}){
  const url=new URL(request.url),method=request.method;
  const result=(value,status=200)=>({value,status});
  if(!['GET','POST'].includes(method))return result({ok:false,error:'Method not allowed'},405);
  let params;
  if(method==='GET'){
    if([...url.searchParams.keys()].some(key=>url.searchParams.getAll(key).length!==1))return result({ok:false,error:'店铺或查询参数重复'},400);
    params=Object.fromEntries(url.searchParams);
  }else{
    if(!request.headers.get('content-type')?.startsWith('application/json'))return result({ok:false,error:'需要 JSON 请求'},415);
    const reader=request.body?.getReader(),chunks=[];let size=0;
    if(!reader)return result({ok:false,error:'请求为空'},400);
    while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>10*1024*1024){await reader.cancel();return result({ok:false,error:'请求过大'},413);}chunks.push(part.value);}
    try{params=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return result({ok:false,error:'JSON 无效'},400);}
    if([...url.searchParams.keys()].some(key=>!['platform','tenant_id','shop_id'].includes(key)||url.searchParams.getAll(key).length!==1||url.searchParams.get(key)!==params?.[key]))return result({ok:false,error:'店铺上下文不一致'},400);
  }
  if(!params||typeof params!=='object'||Array.isArray(params))return result({ok:false,error:'请求无效'},400);
  if(!['xianyu','taobao'].includes(params.platform))return result({ok:false,error:'该平台商品运营未接入'},400);
  const directory=await shops();
  if(!directory.shops.some(row=>row.platform===params.platform&&row.tenant_id===params.tenant_id&&row.shop_id===params.shop_id))return result({ok:false,error:'店铺未授权'},403);
  if(params.platform==='taobao'&&!['taobao_status','taobao_enqueue','taobao_pause','taobao_verify'].includes(params.operation))return result({ok:false,error:'淘宝暂只接入自动发品与发布记录'},400);
  const raw=JSON.stringify({resource:'operations',method,params});
  try{
    const endpoint=params.platform==='taobao'?'http://127.0.0.1:19926/internal/operations':'http://127.0.0.1:19923/internal/operations';
    const response=await fetcher(endpoint,{method:'POST',body:raw,headers:signedHeaders(await secret(),raw),redirect:'error',signal:AbortSignal.timeout(45000)});
    const text=await response.text();if(text.length>10*1024*1024)throw Error('RESPONSE_TOO_LARGE');
    const value=JSON.parse(text);return result(value,response.status);
  }catch{return result({ok:false,error:method==='POST'?'提交结果未能确认，请查看任务记录；不会自动重试':'商品运营服务暂不可用'},502);}
}
