import {createHmac,timingSafeEqual} from 'node:crypto';
const canonical=(tenant,plugin,at,method,path,body)=>[tenant,plugin,at,method,path,body].join('\n');
export function consoleGatewayHeaders(secret,{method,path,body='',tenant='107',plugin='wanda-seat-autoquote'}){
  const at=String(Date.now());
  return {'X-Agent-Console-Tenant':tenant,'X-Agent-Console-Plugin':plugin,'X-Agent-Console-Time':at,'X-Agent-Console-Signature':createHmac('sha256',secret).update(canonical(tenant,plugin,at,method,path,body)).digest('hex')};
}
export function verifyConsoleGateway(secret,request,body=''){
  const h=request.headers,tenant=h.get('x-agent-console-tenant'),plugin=h.get('x-agent-console-plugin'),at=h.get('x-agent-console-time'),signature=h.get('x-agent-console-signature');
  if(!secret||tenant!=='107'||plugin!=='wanda-seat-autoquote'||!at||!Number.isFinite(Number(at))||Math.abs(Date.now()-Number(at))>60000||!/^[a-f0-9]{64}$/.test(signature||''))return false;
  const expected=createHmac('sha256',secret).update(canonical(tenant,plugin,at,request.method,new URL(request.url).pathname,body)).digest('hex');
  return timingSafeEqual(Buffer.from(expected),Buffer.from(signature));
}
