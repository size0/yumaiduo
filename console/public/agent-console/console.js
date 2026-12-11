import {createImageComposer} from './images.js';
import {toContent} from './message-content.js';
import {renderSeatMapSvg} from './seat-map.js';
const ticketEmbed=new URLSearchParams(location.search).get('ticket_embed')==='1';
const pluginSdk=!ticketEmbed&&window.parent!==window?import('./plugin-sdk.js').then(async({createPluginSdk})=>{const sdk=createPluginSdk();await sdk.ready();return sdk;}):null;
async function apiFetch(path,options){return pluginSdk?(await pluginSdk).authedFetch('ui/'+path,options):fetch(new URL(path,import.meta.url),options);}
const $=selector=>document.querySelector(selector);
let bootstrap=null,busy=false,controller=null,sessionId=crypto.randomUUID(),context=null,turns=[],toastTimer;
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;}
function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,4200);}
function exportJson(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const link=node('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function loadBootstrap(){try{const response=await apiFetch('api/bootstrap');if(!response.ok)throw Error('读取失败');bootstrap=await response.json();$('#connection-label').textContent=bootstrap.connected?'运行配置已连接 · '+bootstrap.model.name:'运行配置未连接';}catch{$('#connection-label').textContent='连接暂不可用';}}
$('#refresh').onclick=loadBootstrap;
window.addEventListener('beforeunload',event=>{if(busy){event.preventDefault();event.returnValue='';}});
function syncChat(){for(const selector of ['#send-chat','#chat-input','#new-session'])$(selector).disabled=busy||composer.pending;composer.setDisabled(busy);$('#stop-chat').hidden=!busy;$('#chat-status').textContent=busy?'处理中':'准备就绪';}
const composer=createImageComposer($('#console-composer'),$('#chat-input'),toast,syncChat,{maxImages:1});
function renderFacts(state){
  const q=state.request||{},rows=[['影院',q.cinema_name||'待核实'],['影片',q.movie||'待补充'],['场次',[q.date,q.time].filter(Boolean).join(' ')||'待补充'],['张数',q.quantity??'未明确'],['座位',q.selected_seats?.join('、')|| (q.requested_row?q.requested_row+'排 · 待选座':'尚未选座')],['报价',state.quote?.status==='quoted'?(state.quote.total_price_cents/100).toFixed(2)+' 元':state.quote?.status||'尚未取得确定报价']];
  $('#debug-facts').replaceChildren();for(const [label,value] of rows){const row=node('div');row.append(node('dt','',label),node('dd','',String(value)));$('#debug-facts').append(row);}
  $('#task-revision').textContent=state.requirement_version?'需求 v'+state.requirement_version:'任务已更新';
  const map=state.seat_map;$('#debug-map').hidden=!map;if(map)$('#debug-map').src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(renderSeatMapSvg(map));
}
function bubble(role,text,image){const el=node('div','chat-bubble'+(role==='user'?' user':role==='error'?' error':''));el.append(node('span','sender',role==='user'?'测试买家':role==='error'?'本轮状态':'Agent'),node('span','body',text));if(image){const img=node('img');img.src=image;img.alt='本轮测试截图';el.append(img);}$('#chat-log').append(el);$('#chat-log').scrollTop=$('#chat-log').scrollHeight;return el;}
function replyMap(reply,map){const button=node('button','reply-map');button.type='button';button.setAttribute('aria-label','放大本轮座位图');const img=node('img','agent-map');img.alt='Agent 本轮选座方案图';img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(renderSeatMapSvg(map));button.append(img,node('span','','点击放大座位图'));button.onclick=()=>{$('#large-map').src=img.src;$('#map-dialog').showModal();};reply.append(button);$('#chat-log').scrollTop=$('#chat-log').scrollHeight;}
$('#close-map').onclick=()=>$('#map-dialog').close();
function trace(event){if(!['tool_start','tool_end','tool_observation','run_error','verification_event'].includes(event.type))return;const host=$('#debug-trace');if(!host.querySelector('details'))host.replaceChildren();const detail=node('details','trace-entry'),summary=node('summary','',(event.name||event.type)+(event.result?.status?' · '+event.result.status:''));const body=node('pre','',JSON.stringify(event,null,2));detail.append(summary,body);host.append(detail);}
async function sendChat(){
  if(busy||composer.pending)return;const text=$('#chat-input').value.trim();let images;
  try{images=await composer.getRecords();}catch(e){toast(e.message);return;}
  if(!text&&!images.length)return;if(turns.length>=15){toast('本会话已达15轮，请导出后新建会话');return;}
  const previousMapId=context?.data?.seat_map?.id;
  busy=true;syncChat();controller=new AbortController();const turn={id:crypto.randomUUID(),text,events:[],reply:'',image:images[0]?.dataUrl||null,status:'running'};turns.push(turn);
  if($('#chat-log .chat-empty'))$('#chat-log').replaceChildren();bubble('user',text||'发送了一张截图',turn.image);const reply=bubble('assistant','');$('#chat-input').value='';composer.clear();
  const history=turns.slice(0,-1).filter(t=>t.status==='completed').flatMap(t=>[{role:'user',content:t.text||'[图片]'},{role:'assistant',content:t.reply}]);
  const payload={session_id:sessionId,request_id:turn.id,mode:'live',model:'deepseek-flash',city_name:'',shop_rules:'',recognition_provider:context?.data?.pipeline||'wanda',messages:[...history,{role:'user',content:toContent(text||'请核实这张截图。',images)}],...(context?{context}:{})};
  let done=false,failure=false;
  try{
    const response=await apiFetch('api/debug/turn',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:controller.signal});if(!response.ok){const result=await response.json();throw Error(result.error||'调试请求失败');}
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
    const consume=block=>{const data=block.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n').trim();if(!data)return;if(data==='[DONE]'){done=true;return;}const event=JSON.parse(data);turn.events.push(event);if(event.type==='delta'){turn.reply+=event.content||'';reply.querySelector('.body').textContent=turn.reply;$('#chat-log').scrollTop=$('#chat-log').scrollHeight;}else if(event.type==='run_end'&&typeof event.reply==='string'){turn.reply=event.reply;reply.querySelector('.body').textContent=turn.reply;}else if(event.type==='state'){context=event.context;renderFacts(context.data);if(!context.data.request?.selected_seats?.length&&context.data.seat_map?.id!==previousMapId)turn.map=context.data.seat_map;}else if(event.type==='agent_event')trace(event.event);else if(event.type==='error'){failure=true;turn.error=event.message;bubble('error',event.message);}};
    while(true){const {value,done:ended}=await reader.read();buffer+=decoder.decode(value||new Uint8Array(),{stream:!ended});let boundary;while((boundary=buffer.indexOf('\n\n'))>=0){consume(buffer.slice(0,boundary));buffer=buffer.slice(boundary+2);}if(ended){if(buffer.trim())consume(buffer);break;}}
    if(!done&&!failure)throw Error('连接中断，本轮结果未完成；不会自动重发。');turn.status=done&&!failure?'completed':'failed';if(turn.status==='completed'&&turn.map)replyMap(reply,turn.map);
  }catch(e){turn.status='failed';turn.error=e.name==='AbortError'?'本轮已停止，不会自动重发。':e.message;bubble('error',turn.error);}finally{if(!turn.reply&&!turn.map)reply.remove();busy=false;controller=null;syncChat();}
}
$('#console-composer').onsubmit=e=>{e.preventDefault();sendChat();};$('#chat-input').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();sendChat();}});
$('#stop-chat').onclick=()=>controller?.abort();
$('#new-session').onclick=()=>{if(busy)return;sessionId=crypto.randomUUID();context=null;turns=[];$('#chat-log').replaceChildren();$('#debug-trace').textContent='新会话已建立，等待工具调用。';$('#debug-facts').replaceChildren();$('#debug-map').hidden=true;$('#task-revision').textContent='等待输入';composer.clear();toast('已建立独立新会话');};
for(const button of document.querySelectorAll('[data-prompt]'))button.onclick=()=>{$('#chat-input').value=button.dataset.prompt;$('#chat-input').focus();};
$('#export-chat').onclick=()=>exportJson('agent-studio-session-'+sessionId.slice(0,8)+'.json',{version:1,session_id:sessionId,message_sent:false,transactions_enabled:false,turns,context});
loadBootstrap();
