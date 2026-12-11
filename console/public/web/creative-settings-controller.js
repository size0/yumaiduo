(()=>{
 const $=id=>document.getElementById(id);
 const channels=['text','image'],channelNames={text:'文案接口',image:'生图接口'};
 const cid=(channel,field)=>'creative-'+channel+'-'+field;
 const connectionValues=channel=>({baseUrl:$(cid(channel,'base')).value.trim().replace(/\/$/,''),model:$(cid(channel,'model')).value.trim()});
 const promptIds={copyPrompt:'publish-v2-copy-prompt',imagePrompt:'publish-v2-image-prompt',processPrompt:'publish-v2-process-prompt',fixedTitle:'creative-fixed-title',fixedDescription:'creative-fixed-description'};
 const names={movie_specific:'指定影片',generic:'通用电影票',wanda_member:'万达会员座'};
 let kind='movie_specific',ready=false,busy=false,savedConnections={},drafts={},savedTemplates={};
 const read=ids=>Object.fromEntries(Object.entries(ids).map(([key,id])=>[key,$(id).value.trim()]));
 const same=(a,b)=>a&&b&&Object.keys(a).every(key=>a[key]===b[key]);
 const msg=(id,value)=>{$(id).textContent=value;};
 const pendingKey=channel=>Boolean($(cid(channel,'key')).value.trim()||$(cid(channel,'clear')).checked);
 function credentialStatus(channel,result){msg(cid(channel,'key-status'),result.apiKeyConfigured?'已配置密钥'+(result.apiKeySource==='environment'?'（沿用服务器配置）':''):'未配置密钥，此接口已停用');}
 function connectionDirty(channel){return !same(connectionValues(channel),savedConnections[channel])||pendingKey(channel);}
 function capture(){if(ready)drafts[kind]=read(promptIds);}
 function templateMessage(){msg('creative-template-msg',same(read(promptIds),savedTemplates[kind])?'当前模板与服务器配置一致':'当前模板有未保存的修改');}
 function controls(){for(const id of ['creative-text-save','creative-image-save','creative-template-save'])$(id).disabled=!ready||busy;document.querySelectorAll('[data-creative-kind]').forEach(b=>b.disabled=!ready||busy);}
 function select(next,keep=true){if(keep)capture();kind=next;for(const [key,id] of Object.entries(promptIds))$(id).value=drafts[kind][key];document.querySelectorAll('[data-creative-kind]').forEach(b=>{b.classList.toggle('active',b.dataset.creativeKind===kind);b.setAttribute('aria-pressed',String(b.dataset.creativeKind===kind));});$('creative-template-save').textContent='保存'+names[kind]+'模板';msg('creative-template-hint',kind==='wanda_member'?'用于万达会员座位代买，不绑定影片。生成商品时选择“万达会员座”使用此模板。':kind==='generic'?'用于长期挂售的通用电影票，不绑定具体影片。生成通用商品时自动使用。':'用于所选单部电影，结合影片资料和海报生成。生成单部电影商品时自动使用。');templateMessage();}
 async function request(method,payload){
  const shop=window.operationsContext?.shopId||$('ai-shop')?.value,controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
  try{const r=await fetch('/movie-ticket-publisher/api/creative/settings',{method,cache:'no-store',headers:{accept:'application/json',...(shop?{'x-yumaiduo-shop-id':shop}:{}),...(payload?{'content-type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{}),signal:controller.signal});let x;try{x=await r.json();}catch{throw Error('接口返回非 JSON（HTTP '+r.status+'）');}if(!r.ok||x.error)throw Error(x.error||'HTTP '+r.status);return x;}finally{clearTimeout(timer);}
 }
 function validate(values){if(Object.values(values).some(v=>typeof v!=='string'||v.length>10000))throw Error('单项内容不能超过 10000 字符');}
 async function load(){
  if(busy)return;busy=true;controls();const ids=[...channels.flatMap(channel=>['base','model','key','clear'].map(field=>cid(channel,field))),...Object.values(promptIds)];ids.forEach(id=>$(id).disabled=true);msg('publish-v2-creative-msg','正在读取配置…');
  try{const x=await request('GET');for(const channel of channels){if(!x.connections?.[channel]||!x.connectionStatus?.[channel])throw Error('接口版本不匹配');const connection=x.connections[channel];$(cid(channel,'base')).value=connection.baseUrl||'';$(cid(channel,'model')).value=connection.model||'';$(cid(channel,'key')).value='';$(cid(channel,'clear')).checked=false;savedConnections[channel]=connectionValues(channel);credentialStatus(channel,x.connectionStatus[channel]);msg(cid(channel,'msg'),'已读取配置');}if(Object.keys(names).some(name=>!x.templates?.[name]))throw Error('接口版本不匹配，未读取到完整模板');$('creative-legacy-prompts').hidden=!x.legacyTemplateUnassigned;$('creative-legacy-content').textContent=x.legacyTemplateUnassigned?'文案提示词：\n'+x.copyPrompt+'\n\n主图风格：\n'+x.imagePrompt+'\n\n流程图风格：\n'+x.processPrompt:'';savedTemplates=structuredClone(x.templates);drafts=structuredClone(x.templates);ready=true;select(kind,false);msg('publish-v2-creative-msg','');}
  catch(e){msg('publish-v2-creative-msg','读取失败：'+e.message+'，请刷新页面后重试');}
  finally{busy=false;ids.forEach(id=>$(id).disabled=!ready);controls();}
 }
 async function saveConnection(channel){
  if(!ready||busy)return;const snapshot=connectionValues(channel),keyInput=$(cid(channel,'key')),clearInput=$(cid(channel,'clear')),sentKey=keyInput.value,sentClear=clearInput.checked,newKey=sentKey.trim();
  try{validate(snapshot);if(newKey&&sentClear)throw Error('填写新密钥和清除密钥只能选择一种');if(newKey&&(newKey.length>4096||/[\s\x00-\x1f\x7f]/u.test(newKey)))throw Error('密钥格式不正确');}catch(e){msg(cid(channel,'msg'),e.message);return;}
  const payload={...snapshot};if(newKey)payload.apiKey=newKey;if(sentClear)payload.clearApiKey=true;busy=true;controls();msg(cid(channel,'msg'),'正在保存…');
  try{const accepted=await request('PUT',{connections:{[channel]:payload}}),x=await request('GET');if(!same(snapshot,x.connections?.[channel]))throw Error('连接设置回读不一致');const state=x.connectionStatus?.[channel];if((newKey||sentClear)&&(!accepted.connectionKeysUpdated?.includes(channel)||!state||accepted.connectionStatus?.[channel]?.apiKeyRevision!==state.apiKeyRevision||state.apiKeyConfigured===sentClear))throw Error('密钥状态回读未确认');savedConnections[channel]={...x.connections[channel]};credentialStatus(channel,state);if(keyInput.value===sentKey)keyInput.value='';if(clearInput.checked===sentClear)clearInput.checked=false;msg(cid(channel,'msg'),connectionDirty(channel)?'已保存，仍有未保存修改':'已保存并回读确认');}
  catch(e){msg(cid(channel,'msg'),'保存未确认：'+e.message+'。输入已保留。');}
  finally{busy=false;controls();templateMessage();for(const other of channels)if(other!==channel&&connectionDirty(other))msg(cid(other,'msg'),'有未保存的修改');}
 }
 async function saveTemplate(){
  if(!ready||busy)return;capture();const target=kind,snapshot={...drafts[target]};try{validate(snapshot);if(Boolean(snapshot.fixedTitle)!==Boolean(snapshot.fixedDescription))throw Error('固定标题和固定文案请同时填写，或同时留空');if(snapshot.fixedTitle.length>60)throw Error('固定标题不能超过60字');}catch(e){msg('creative-template-msg',e.message);return;}
  busy=true;controls();msg('creative-template-msg','正在保存'+names[target]+'模板…');
  try{await request('PUT',{templates:{[target]:snapshot}});const x=await request('GET');if(!same(snapshot,x.templates?.[target]))throw Error('模板回读不一致');savedTemplates[target]={...x.templates[target]};capture();msg('creative-template-msg',same(drafts[target],savedTemplates[target])?names[target]+'模板已保存，生成时自动使用':'本次模板已保存，仍有未保存修改');}
  catch(e){msg('creative-template-msg','保存未确认：'+e.message+'。当前编辑已保留。');}
  finally{busy=false;controls();for(const channel of channels)if(connectionDirty(channel))msg(cid(channel,'msg'),'有未保存的修改');}
 }
 async function init(){const platformScope=await window.consoleContext.ready.catch(()=>null);if(!platformScope||platformScope.platform!=="xianyu")return;
  document.querySelectorAll('[data-creative-kind]').forEach(b=>b.onclick=()=>{if(ready&&!busy)select(b.dataset.creativeKind);});
  for(const id of Object.values(promptIds))$(id).addEventListener('input',()=>{capture();if(!busy)templateMessage();});
  for(const channel of channels){for(const field of ['base','model','key','clear'])$(cid(channel,field)).addEventListener(field==='clear'?'change':'input',()=>{if(!busy)msg(cid(channel,'msg'),connectionDirty(channel)?'有未保存的修改':'与服务器配置一致');});$(cid(channel,'save')).onclick=()=>saveConnection(channel);}
  $('creative-template-save').onclick=saveTemplate;load();
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
