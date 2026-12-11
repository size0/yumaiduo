/* Taobao uses the existing trusted console scope; the browser never supplies a CDP URL. */
window.mountTaobaoPublisher=async function(scope){
 const main=document.querySelector('.ops-main');
 const section=document.createElement('section');section.className='ops-panel taobao-publisher';
 const heading=document.createElement('h2');heading.textContent='千牛电影票自动发品';section.append(heading);
 const note=document.createElement('p');note.textContent='使用当前店铺的电影票模板，保留模板的规格、价格和库存，发货时间为24小时内。文案与图片可自动生成；发布结果以商品回查为准。';section.append(note);
 const form=document.createElement('form');form.className='taobao-publish-form';
 const fields={};
 function field(name,label,type='text',value=''){
  const wrap=document.createElement('label');wrap.textContent=label;const input=document.createElement(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;input.name=name;input.value=value;wrap.append(input);form.append(wrap);fields[name]=input;return input;
 }
 const generate=field('generate','自动生成文案和两张商品图片','checkbox');generate.checked=true;
 const kindWrap=document.createElement('label');kindWrap.textContent='商品类型';const kind=document.createElement('select');for(const [v,t]of [['generic','通用电影票'],['wanda_member','万达会员座'],['movie_specific','指定影片']])kind.add(new Option(t,v));kindWrap.append(kind);form.append(kindWrap);
 field('movieName','影片名称（指定影片时填写）');
 field('requirement','发品要求','textarea','电影票代订服务；先确认城市、影院、场次和座位，再确认实际报价。');
 const title=field('title','商品标题（关闭自动生成时使用）','text','全国电影票代订');title.maxLength=60;
 field('description','商品说明（关闭自动生成时使用）','textarea','请先发送城市、影院、影片、场次及座位截图，核实报价后再下单。商品价格与服务规则以具体场次确认为准。');
 const count=field('count','本批商品数量','number','1');count.min='1';count.max='30';count.step='1';
 const interval=field('interval','每件间隔（分钟）','number','10');interval.min='1';interval.max='1440';interval.step='1';
 field('due','开始时间（留空立即）','datetime-local');
 const shelfWrap=document.createElement('label');shelfWrap.textContent='发布后状态';const shelf=document.createElement('select');shelf.add(new Option('放入仓库','warehouse'));shelf.add(new Option('立刻上架','on_sale'));shelfWrap.append(shelf);form.append(shelfWrap);
 const submit=document.createElement('button');submit.type='submit';submit.textContent='创建自动发品任务';const refresh=document.createElement('button');refresh.type='button';refresh.textContent='刷新连接与记录';form.append(submit,refresh);section.append(form);
 const status=document.createElement('p');status.setAttribute('role','status');section.append(status);
 const table=document.createElement('table'),thead=document.createElement('thead'),head=document.createElement('tr');for(const h of ['商品','状态','新商品 ID','说明','操作']){const th=document.createElement('th');th.textContent=h;head.append(th);}thead.append(head);const body=document.createElement('tbody');table.append(thead,body);section.append(table);
 for(const el of [...main.children])if(!el.classList.contains('console-context'))el.hidden=true;main.append(section);
 const tabs=document.querySelector('.ops-tabs');if(tabs){tabs.replaceChildren();for(const [label,target]of [['自动发品',form],['发布记录',table]]){const button=document.createElement('button');button.type='button';button.textContent=label;button.onclick=()=>target.scrollIntoView({behavior:'smooth',block:'start'});tabs.append(button);}}
 let requestId=null,pendingBatch=null,submitting=false;
 const labels={QUEUED:'待执行',PREPARING:'正在生成与填表',SUBMITTING:'提交中',PENDING_CONFIRMATION:'结果待核实',PUBLISHED:'已创建并回查',FAILED:'失败',PAUSED:'已暂停'};
 const friendly={TAOBAO_SECURITY_VERIFICATION_REQUIRED:'淘宝要求手动安全验证；当前任务暂停，只读核查后再处理',TAOBAO_BROWSER_UNAVAILABLE:'千牛浏览器尚未连接',TAOBAO_LOGIN_REQUIRED:'请在专用浏览器登录千牛',TAOBAO_SHOP_NOT_BOUND:'尚未配置此店铺的千牛浏览器',TAOBAO_FORM_SCOPE_MISMATCH:'登录账号或电影票模板与当前店铺不一致',CREATIVE_NOT_CONFIGURED:'请先配置文案和图片生成服务',TAOBAO_SUBMIT_RESULT_UNKNOWN:'提交结果未知，仅查询，不重复发布'};
 async function api(operation,input,taskId){
  const params={platform:'taobao',tenant_id:scope.tenant_id,shop_id:scope.shop_id,operation};let response;
  if(operation==='taobao_status')response=await fetch('/agent-console/api/operations?'+new URLSearchParams(params));
  else response=await fetch('/agent-console/api/operations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...params,input,task_id:taskId})});
  const d=await response.json();if(!response.ok||d.ok===false)throw Error(friendly[d.error]||d.error||'请求失败');return d;
 }
 async function load(){
  try{const d=await api('taobao_status');status.textContent=(d.browser?'千牛浏览器已连接':'千牛浏览器未连接')+'；模板 '+d.templateId+'；'+(d.creativeConfigured?'文案与图片生成已配置':'文案与图片生成尚未配置');body.replaceChildren();
   for(const row of d.items||[]){const tr=document.createElement('tr');for(const value of [row.title,labels[row.status]||row.status,row.item_id||'—',friendly[row.error]||row.error||'']){const td=document.createElement('td');td.textContent=value;tr.append(td);}const td=document.createElement('td');if(['QUEUED','PENDING_CONFIRMATION'].includes(row.status)){const b=document.createElement('button');b.type='button';b.textContent=row.status==='QUEUED'?'暂停':'只读核查';b.onclick=async()=>{b.disabled=true;try{await api(row.status==='QUEUED'?'taobao_pause':'taobao_verify',null,row.id);await load();}catch(e){status.textContent=e.message;b.disabled=false;}};td.append(b);}tr.append(td);body.append(tr);}
  }catch(e){status.textContent=e.message;}
 }
 form.onsubmit=async event=>{
  event.preventDefault();if(submitting)return;
  const n=Number(count.value),gap=Number(interval.value);if(!Number.isInteger(n)||n<1||n>30||!Number.isInteger(gap)||gap<1||gap>1440){status.textContent='数量或间隔不正确';return;}
  submitting=true;submit.disabled=true;requestId||=crypto.randomUUID();const start=fields.due.value?new Date(fields.due.value).getTime():Date.now();
  pendingBatch||=Array.from({length:n},(_,i)=>({requestId:requestId+'-'+i,title:fields.title.value,description:fields.description.value,inheritSku:true,deliveryHours:24,shelf:shelf.value,dueAt:new Date(start+i*gap*60000).toISOString(),generate:generate.checked,kind:kind.value,movieName:fields.movieName.value,requirement:fields.requirement.value}));
  for(const el of form.elements)if(el!==submit&&el!==refresh)el.disabled=true;
  try{for(const input of pendingBatch)await api('taobao_enqueue',input);requestId=null;pendingBatch=null;for(const el of form.elements)el.disabled=false;submit.textContent='创建自动发品任务';await load();}
  catch(e){status.textContent=e.message+'；本批参数已保留，继续时使用同一任务编号。';submit.textContent='继续核对并提交本批';}finally{submitting=false;submit.disabled=false;}
 };
 refresh.onclick=load;await load();
};
