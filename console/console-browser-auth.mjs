import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

const COOKIE='__Secure-customer-agent-console';
const PAGES=new Set(['shops','assistant','replies','qa','rules','quotes','orders','operations','features']);
const SESSION_SECONDS=8*60*60;
export function createBrowserAccess({secret,origin,now=Date.now}){
  const pending=new Map();
  const sign=payload=>createHmac('sha256',secret).update('customer-console-browser-v1.'+payload).digest('base64url');
  const cookie=(value,seconds)=>`${COOKIE}=${value}; Path=/agent-console/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
  const session=()=>{
    const payload=Buffer.from(JSON.stringify({aud:origin,scope:'xianyu:107:2313315754:2464035965',until:now()+SESSION_SECONDS*1000,nonce:randomBytes(16).toString('base64url')})).toString('base64url');
    return cookie(payload+'.'+sign(payload),SESSION_SECONDS);
  };
  return {
    issue(page){
      if(!PAGES.has(page))throw Error('INVALID_BROWSER_PAGE');
      for(const [key,item]of pending)if(item.until<=now())pending.delete(key);
      if(pending.size>=1000)throw Error('BROWSER_CONNECTION_BUSY');
      const code=randomBytes(32).toString('base64url');pending.set(code,{page,until:now()+120000});
      return {ok:true,url:origin+'/agent-console/connect#code='+code,expires_in:120};
    },
    exchange(code){
      if(typeof code!=='string'||!/^[\w-]{43}$/.test(code))return null;
      const item=pending.get(code);pending.delete(code);
      if(!item||item.until<=now())return null;
      return {cookie:session(),location:'/agent-console/web/'+item.page};
    },
    issueTrusted:()=>session(),
    authenticated(request){
      const values=(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(COOKIE+'='));
      if(values.length!==1)return false;
      const token=values[0].slice(COOKIE.length+1);if(token.length>1000)return false;
      const [payload,mac,...extra]=token.split('.');if(extra.length||!payload||!mac)return false;
      const expected=sign(payload),a=Buffer.from(mac),b=Buffer.from(expected);
      if(a.length!==b.length||!timingSafeEqual(a,b))return false;
      try{const data=JSON.parse(Buffer.from(payload,'base64url').toString());return data.aud===origin&&data.scope==='xianyu:107:2313315754:2464035965'&&Number.isSafeInteger(data.until)&&data.until>now()&&data.until<=now()+SESSION_SECONDS*1000;}catch{return false;}
    },
    clearCookie:()=>cookie('',0),
  };
}
