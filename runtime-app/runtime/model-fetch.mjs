// Pin the public DNS result for configurable model connections. No redirects.
import {lookup} from 'node:dns/promises';
import {BlockList,isIP} from 'node:net';
import https from 'node:https';
import {Readable} from 'node:stream';
const blocked=new BlockList();
for(const [network,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]])blocked.addSubnet(network,prefix,'ipv4');
const publicV6=new BlockList();publicV6.addSubnet('2000::',3,'ipv6');
for(const [network,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])blocked.addSubnet(network,prefix,'ipv6');
export function publicAddress(address){const type=isIP(address);return type===4?!blocked.check(address,'ipv4'):type===6&&publicV6.check(address,'ipv6')&&!blocked.check(address,'ipv6');}
export async function modelFetch(input,options={}){
 const url=new URL(input),host=url.hostname.replace(/^\[|\]$/g,'');
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!host||host==='localhost'||/\.(?:local|localhost)\.?$/i.test(host))throw Error('MODEL_ENDPOINT_REJECTED');
 const dnsStarted=Date.now();
 const addresses=await new Promise((resolve,reject)=>{
  const abort=()=>reject(Error('MODEL_ABORTED'));
  if(options.signal?.aborted){abort();return;}
  options.signal?.addEventListener('abort',abort,{once:true});
  lookup(host,{all:true}).then(resolve,reject).finally(()=>options.signal?.removeEventListener('abort',abort));
 });
 if(!addresses.length||addresses.some(row=>!publicAddress(row.address)))throw Error('MODEL_ENDPOINT_REJECTED');
 const selected=addresses[0],dnsMs=Date.now()-dnsStarted;
 const requestStarted=Date.now();
 return new Promise((resolve,reject)=>{
  const request=https.request(url,{method:options.method||'GET',headers:options.headers,signal:options.signal,
   lookup:(hostname,settings,callback)=>callback(null,settings?.all?[selected]:selected.address,selected.family)},response=>{
    if(response.statusCode>=300&&response.statusCode<400){response.resume();reject(Error('MODEL_REDIRECT_REJECTED'));return;}
    try{
      const headers=new Headers();for(const [key,value]of Object.entries(response.headers))if(value!=null)headers.set(key,Array.isArray(value)?value.join(', '):value);
      if([204,205].includes(response.statusCode)){response.resume();resolve(new Response(null,{status:response.statusCode,headers}));return;}
      const res=new Response(Readable.toWeb(response),{status:response.statusCode,headers});res.__modelTiming={dns_ms:dnsMs,connect_ms:Date.now()-requestStarted};resolve(res);
    }catch{response.destroy();reject(Error('MODEL_RESPONSE_INVALID'));}
   });
  request.on('error',()=>reject(Error('MODEL_CONNECTION_FAILED')));
  request.setTimeout(20000,()=>request.destroy());
  request.end(options.body);
 });
}
