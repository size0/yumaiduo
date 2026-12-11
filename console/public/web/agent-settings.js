/* Bind the original controls in place. Never render a replacement settings UI. */
window.renderAgentSettings=async({api,page,dirty})=>{
 const $=id=>document.getElementById(id);
 const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;};
 const replies=page==='replies';
 document.querySelectorAll('.panel').forEach(panel=>panel.classList.toggle('active',panel.id===(replies?'panel-replies':'panel-assistant')));
 document.querySelectorAll('.ticket-nav-item').forEach(link=>{const active=new URL(link.href,location.href).pathname.split('/').pop()===(replies?'replies':'assistant');link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});
 for(const el of document.querySelectorAll('#panel-assistant input,#panel-assistant select,#panel-assistant button'))el.disabled=true;
 const settings=await api.settingsRead(),values=settings.values;
 if(replies){
  document.title='票务运营工作台 · 回复文案';
  const host=$('rc-cards');host.replaceChildren();$('stage-nav').replaceChildren(node('span','', '已接入文案：购票须知、付款后通知、首次打招呼；其他阶段未接入'));
  for(const [key,label,rows]of [['purchase_notice','购票须知',6],['paid_notice','付款后通知',3],['greeting_notice','首次打招呼',3]]){
   const card=node('div','card'),head=node('div','card-head',label),body=node('div','card-body'),wrap=node('div','ta-wrap'),input=node('textarea');
   input.rows=rows;input.value=values.notices[key]||'';input.setAttribute('aria-label',label);input.maxLength=key==='purchase_notice'?6000:2000;wrap.append(input);
   const save=node('button','btn primary','保存'+label),status=node('span','save-status');status.setAttribute('role','status');
   if(key==='greeting_notice'){
    body.append(node('p','hint','首次招呼在功能设置中开启；当前支持闲鱼。文案不由模型改写，可用 [粉丝昵称]、[影院名]、[影片名]。'));
    if(settings.scope?.platform!=='xianyu'){input.disabled=true;save.disabled=true;status.textContent='本平台未接入';}
   }
   input.oninput=()=>{dirty.add(key);status.textContent='有未保存修改';};
   save.onclick=async()=>{save.disabled=true;input.disabled=true;try{await api.saveSettings({notices:{[key]:input.value}});dirty.delete(key);status.textContent='已保存到服务端';$('preview-bubbles').textContent=input.value;}catch(error){status.textContent=error.message+'；请刷新核对，未自动重发。';}finally{save.disabled=false;input.disabled=false;}};
   body.append(wrap,save,status);card.append(head,body);host.append(card);
  }
  $('preview-bubbles').textContent=values.notices.purchase_notice||values.notices.paid_notice||'暂无已保存文案';
  document.querySelectorAll('#panel-replies .header-right button,#panel-replies .push-bar').forEach(el=>{el.hidden=true;});
  return;
 }
 const header=document.querySelector('#panel-assistant .header-right');if(header&&!header.querySelector('a')){const debug=node('a','btn','会话调试');debug.href='../#debug';header.append(debug);}
 const status=$('assistant-save-status');status.setAttribute('role','status');
 const sourceLabels={shop_override:'本店配置',shop_legacy:'本店配置（原设置）',server_credentials:'服务器默认（连接配置）',server_settings:'服务器默认（基础设置）',runtime_default:'服务器默认（运行时内置）',runtime_environment:'服务器默认（运行环境）',provided_credentials:'服务器连接配置',missing:'未配置',configured:'来源待核实',channel_binding:'店铺接入配置'};
 const effectiveCard=node('section','card effective-settings');effectiveCard.id='effective-agent-settings';effectiveCard.setAttribute('aria-label','当前实际生效配置');
 effectiveCard.append(node('div','card-head','当前实际生效配置'));
 const effectiveBody=node('div','card-body');effectiveCard.append(effectiveBody);document.querySelector('#panel-assistant .page-header').after(effectiveCard);
 function renderEffective(effective){
  effectiveBody.replaceChildren();
  if(!effective||effective.schema_version!==1||['platform','tenant_id','shop_id'].some(k=>effective.scope?.[k]!==settings.scope?.[k])){effectiveBody.append(node('p','hint','未取得当前店铺的运行时配置，请刷新核对。'));return;}
  effectiveBody.append(node('p','hint','使用外部 Agent 接待；下方是已保存配置的实际生效结果。编辑但未保存的内容不影响当前接待。'));
  const fields=[['接待设置',effective.reception.enabled?'开启':'关闭',effective.reception.source],['接待范围',effective.reception.customer_scope+' · '+effective.reception.reply_mode,'channel_binding'],['实际模型',effective.model.model,effective.model.model_source],['实际接口',effective.model.endpoint,effective.model.endpoint_source],['模型密钥',effective.model.key_configured?'已配置 · ••••':'未配置',effective.model.key_source],...['persona','precautions','reply_style'].map((key,i)=>[['店铺人设','注意事项','回复风格'][i],effective.agent[key].value||'（空）',effective.agent[key].source])];
  const list=node('div','effective-settings-list');
  for(const [label,value,source]of fields){const item=node('div','effective-settings-item');item.append(node('strong','',label),node('p','effective-settings-value',value),node('span','hint',sourceLabels[source]||'来源待核实'));list.append(item);}
  effectiveBody.append(list,node('p','hint',`人工回复后等待 ${effective.reception.human_pause_seconds} 秒。接待开关由 Agent 设置与渠道接待设置共同决定；店铺在线情况以连接页为准。`));
  effectiveBody.append(node('p','hint',`呼叫人工关键词：${effective.manual?.keyword||'未配置'}。${effective.manual?.aliases?.length?'同时识别：'+effective.manual.aliases.join('、')+'。':''}`));
 }
 renderEffective(settings.effective);
 const savedModel=values.model;
 $('model-protocol').value=savedModel.base_url.replace(/\/$/,'')==='https://api.deepseek.com'&&savedModel.model.startsWith('deepseek')?'deepseek':'openai_chat';
 $('model-base').value=savedModel.base_url;$('custom-model').value=savedModel.model;
 if(![...$('model').options].some(option=>option.value===savedModel.model))$('model').add(new Option(savedModel.model,savedModel.model));
 $('model').value=savedModel.model;$('apikey').value='';$('apikey').placeholder=(settings.effective?.model.key_configured??savedModel.key_configured)?'已配置：••••（要改就填新的）':'未配置，请填写模型 API Key';
 function protocol(){const custom=$('model-protocol').value==='openai_chat';for(const id of ['model-base-row','custom-model-row']){$(id).removeAttribute('data-original-style');$(id).hidden=!custom;$(id).style.display=custom?'':'none';}const row=$('model').closest('.row');row.hidden=custom;row.style.display=custom?'none':'';}
 protocol();$('model-protocol').onchange=protocol;
 const original={agent:{...values.agent},reception:{...values.reception},memory:{...values.memory},reply_stage:{...values.reply_stage},knowledge:{common:values.knowledge.common},model:{model:savedModel.model,base_url:savedModel.base_url}};
 $('takeover').value=values.reception.takeover_seconds;$('takeover').title='0秒立即处理；大于0时合并连续文字消息，图片、订单卡及付款事件不合并。';
 $('human_pause').value=values.reception.human_pause_seconds??0;$('human_pause').title=settings.scope.platform==='pinduoduo'?'真实人工回复后，按本店设置暂缓后续自动答复；平台自动回复不触发暂停，0 秒关闭等待。':'发送前核对双方聊天记录，人工或其他插件回复后暂缓 AI 咨询回复；0 秒关闭。需鱼麦多 im.message.read 权限。';
 const scopeRadios=[...document.querySelectorAll('input[name=scope]')];
 for(const radio of scopeRadios){radio.checked=(radio.value==='不限制'?'unrestricted':'ticket')===values.reception.business_scope;radio.disabled=false;radio.onchange=()=>{dirty.add('business_scope');status.textContent='有未保存修改';};}
 $('memory_hours').value=values.memory.hours;$('memory_messages').value=values.memory.messages;
 $('stage-slider').value=values.reply_stage.max_stage;
 const stage=$('sw-stage');stage.classList.toggle('on',values.reply_stage.enabled);stage.setAttribute('aria-checked',String(values.reply_stage.enabled));
 stage.onclick=()=>{const on=stage.getAttribute('aria-checked')!=='true';stage.setAttribute('aria-checked',String(on));stage.classList.toggle('on',on);stage.dispatchEvent(new Event('input',{bubbles:true}));};
 for(const [id,label,value]of [['persona','店铺人设',values.agent.persona],['precautions','注意事项',values.agent.precautions],['reply_style','回复风格',values.agent.reply_style],['experience','本店经验',values.knowledge.common]]){
  const input=$(id);input.value=value||'';input.setAttribute('aria-label',label);if(id==='experience')input.maxLength=42000;
  const count=()=>{if($('c-'+id))$('c-'+id).textContent=input.value.length+' / '+input.maxLength;};count();input.addEventListener('input',count);
 }
 const ids=['model-protocol','model-base','custom-model','model','apikey','persona','precautions','reply_style','experience','memory_hours','memory_messages','sw-stage','stage-slider','takeover',...(['xianyu','pinduoduo'].includes(settings.scope.platform)?['human_pause']:[])];
 for(const id of ids){$(id).disabled=false;$(id).removeAttribute('aria-disabled');$(id).addEventListener('input',()=>{dirty.add(id);status.textContent='有未保存修改';});}
 const controls=[...ids.map($),...scopeRadios],saveAll=$('btn-save-assistant'),saveKey=$('btn-save-key'),test=$('btn-test'),enabled=$('sw-enabled');
 for(const el of [saveAll,saveKey,test,enabled]){el.disabled=false;el.removeAttribute('aria-disabled');el.title='';}
 function setEnabled(value){enabled.classList.toggle('on',value);enabled.setAttribute('aria-checked',String(value));}
 setEnabled(values.reception.enabled);
 enabled.onclick=async()=>{enabled.disabled=true;const next=enabled.getAttribute('aria-checked')!=='true';try{const result=await api.saveSettings({reception:{enabled:next}});setEnabled(result.values.reception.enabled);renderEffective(result.effective);status.textContent='接待设置已保存';}catch(error){status.textContent=error.message+'；请刷新核对。';}finally{enabled.disabled=false;}};
 const enabledTip=enabled.closest('.row').querySelector('.tip');if(enabledTip)enabledTip.title='关闭后停止当前店铺接待范围内的新增 Agent 操作，已提交操作继续收集回执；接待范围在功能设置中切换。';
 function modelPatch(){
  const custom=$('model-protocol').value==='openai_chat',candidate={model:custom?$('custom-model').value:$('model').value,base_url:custom?$('model-base').value:'https://api.deepseek.com'};
  const patch=Object.fromEntries(Object.entries(candidate).filter(([key,value])=>value!==original.model[key]));if($('apikey').value)patch.api_key=$('apikey').value;return patch;
 }
 async function save(modelOnly=false){
  const changes={},model=modelPatch();if(Object.keys(model).length)changes.model=model;
  if(!modelOnly){
   const agent=Object.fromEntries(['persona','precautions','reply_style'].filter(key=>$(key).value!==original.agent[key]).map(key=>[key,$(key).value]));if(Object.keys(agent).length)changes.agent=agent;
   if($('experience').value!==original.knowledge.common)changes.knowledge={common:$('experience').value};
   for(const id of ['memory_hours','memory_messages','stage-slider','takeover','human_pause'])if(!$(id).reportValidity())return;
   const groups={reception:{business_scope:scopeRadios.find(r=>r.checked)?.value==='不限制'?'unrestricted':'ticket',takeover_seconds:Number($('takeover').value),human_pause_seconds:Number($('human_pause').value)},memory:{hours:Number($('memory_hours').value),messages:Number($('memory_messages').value)},reply_stage:{enabled:stage.getAttribute('aria-checked')==='true',max_stage:Number($('stage-slider').value)}};
   for(const [group,fields]of Object.entries(groups)){const patch=Object.fromEntries(Object.entries(fields).filter(([key,value])=>value!==original[group][key]));if(Object.keys(patch).length)changes[group]=patch;}
  }
  if(!Object.keys(changes).length){status.textContent='没有需要保存的修改';return;}
  const point=window.consoleContext?.savePoint();for(const control of [...controls,saveAll,saveKey,test,enabled])control.disabled=true;status.textContent='正在保存…';
  try{
   const result=await api.saveSettings(changes);
   renderEffective(result.effective);
   if(changes.model){original.model={model:result.values.model.model,base_url:result.values.model.base_url};$('apikey').value='';$('apikey').placeholder=(result.effective?.model.key_configured??result.values.model.key_configured)?'已配置：••••（要改就填新的）':'未配置';['model-protocol','model-base','custom-model','model','apikey'].forEach(id=>dirty.delete(id));window.consoleContext?.markSaved('model',point);}
   if(changes.agent){Object.assign(original.agent,changes.agent);for(const key of Object.keys(changes.agent)){dirty.delete(key);window.consoleContext?.markSaved('assistant:'+key,point);}}
   if(changes.knowledge){original.knowledge.common=$('experience').value;dirty.delete('experience');window.consoleContext?.markSaved('assistant:experience',point);}
   for(const [group,ids]of [['memory',['memory_hours','memory_messages']],['reply_stage',['sw-stage','stage-slider']]])if(changes[group]){Object.assign(original[group],changes[group]);for(const id of ids){dirty.delete(id);window.consoleContext?.markSaved('assistant:'+id,point);}}
   if(changes.reception){Object.assign(original.reception,changes.reception);dirty.delete('takeover');dirty.delete('human_pause');dirty.delete('business_scope');window.consoleContext?.markSaved('assistant:takeover',point);window.consoleContext?.markSaved('assistant:human_pause',point);window.consoleContext?.markSaved('assistant:scope',point);}
   status.textContent='已保存到服务端，下一轮生效';
  }catch(error){status.textContent=error.message+'；请刷新核对，未自动重发。';}
  finally{for(const control of [...controls,saveAll,saveKey,test,enabled])control.disabled=false;}
 }
 saveAll.onclick=()=>save(false);saveKey.onclick=()=>save(true);
 test.onclick=async()=>{
  for(const control of [...controls,saveAll,saveKey,test,enabled])control.disabled=true;$('test-result').textContent='正在测试，测试不会保存配置…';
  try{const response=await api.call('model-test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(modelPatch())});const result=await response.json();$('test-result').textContent=result.message||result.error||'连接测试未完成';}
  catch{$('test-result').textContent='测试失败，请检查连接；未保存、未发送买家消息。';}
  finally{for(const control of [...controls,saveAll,saveKey,test,enabled])control.disabled=false;}
 };
 $('btn-list-models').disabled=true;$('btn-list-models').textContent='获取模型列表（未接入）';$('btn-list-models').title='模型列表查询未接入，可以手动填写模型 ID';
 document.querySelector('.model-field-hint').textContent='填写模型 ID 后保存；模型列表查询尚未接入。';
 document.querySelector('#panel-assistant .push-tip').textContent='修改后点击“保存全部设置”；模型连接也可在原配置区单独保存。';
 document.querySelector('.model-config .hint').textContent='保存到当前试运行店铺；密钥只在服务端保存。测试连接不会保存配置或发送买家消息。';
 document.querySelector('#panel-assistant .card-note').textContent='人设、注意事项、回复风格和店铺长期知识保存后，从下一轮处理开始生效。';
 $('apikey').closest('.row').querySelector('.tip').title='密钥只在服务端保存，页面仅显示是否已配置。留空保留现有密钥。';
 document.querySelector('.prompt-box summary').textContent='查看已保存配置生成的系统提示词（不含会话数据）';
 $('effective-prompt').textContent='展开后读取 Runtime 当前提示词，尚未保存的编辑不会进入预览。';
 document.querySelector('.prompt-box').ontoggle=async event=>{if(!event.target.open)return;try{const result=await api.read(await api.call('agent-prompt'));$('effective-prompt').textContent=result.prompt;}catch(error){$('effective-prompt').textContent='读取失败：'+error.message;}};
 if(!['xianyu','pinduoduo'].includes(settings.scope.platform)){$('human_pause').disabled=true;$('human_pause').title='当前平台未接入人工后等待设置';}
 $('memory_hours').closest('.row').querySelector('.tip').title='只保留时限内的聊天历史；不会删除已核实的购票需求、报价、订单事实或店铺长期知识。';
 $('memory_messages').closest('.row').querySelector('.tip').title='发送给模型的聊天消息条数上限，买家与客服消息分别计数；不代表自动总结或长期学习。';
 $('stage-hint').textContent='保存后生效，按已核实的当前订单阶段限制新的文字咨询；付款通知、出票回传及截图报价不受此开关影响。';
 if(location.hash==='#knowledge')$('experience').scrollIntoView();else if(location.hash==='#permissions')location.replace('features#sec-fish_reprice');
};
