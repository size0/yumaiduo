// Persistent business settings; values are scoped and validated by the server.
const fields=[
 ['reception.enabled','接待设置','启用 Agent 接待','bool','关闭后停止新增接待和待执行操作，已提交操作继续收集回执。'],
 ['permissions.auto_reprice','交易设置','允许自动改价','bool','结合买家对已送达方案的确认执行；服务端交易权限仍需开放。'],
 ['permissions.allow_probe','报价设置','允许 W+ 核价探针','bool','仍需服务端账号与探针权限；本地调试不执行真实探针。'],
 ['features.recognize_quote.quote_ttl_minutes','报价设置','良票报价有效期（分钟）','number','仅用于良票；万达价格与库存分别处理。',1,1440],
 ['features.showtime_limit.remaining_minutes','报价设置','普通票临近开场限制（分钟）','number','普通票档位按此限制；其他票速由供应商能力决定。',0,1440],
 ['features.fallback_quote.enabled','报价设置','无匹配规则时允许兜底报价','bool','关闭只阻止无匹配规则的兜底，不影响已命中的售价规则。'],
 ['features.fallback_quote.mode','报价设置','兜底采购报价模式','select','',['预估限价','一口价']],
 ['features.fallback_quote.price_capped','报价设置','兜底采购启用限价','bool',''],
 ['features.ticket_premium.enabled','报价设置','自定义兜底采购加限价','bool','未启用时沿用原默认加限价。'],
 ['features.ticket_premium.cap_yuan','报价设置','兜底每张采购加限价（元）','number','只用于没有规则命中时；具体规则的单张限价仍在报价规则页。',0,1000,'0.01'],
 ['features.ticket_release.speed_slow','票速与出票参数','允许普通票','bool',''],
 ['features.ticket_release.speed_fast','票速与出票参数','允许快票','bool',''],
 ['features.ticket_release.speed_flash','票速与出票参数','允许急速票','bool','至少保留一种票速，实际档位由接口按场次选择。'],
 ['features.ticket_release.allow_seat_change','票速与出票参数','采购参数允许换座','bool','写入后续采购参数；不表示自动采购、出票或发货已经启用。'],
 ['notices.purchase_notice','交易通知','万达购票须知','textarea','留空沿用当前默认购票须知。'],
 ['notices.paid_notice','交易通知','万达付款后通知','textarea','留空沿用“稍等我这边出票哈，大概1-10分钟出票”。'],
 ['knowledge.wanda','业务知识','万达业务说明','textarea','填写稳定商品知识，实时价格和座位由工具核实。'],
 ['knowledge.liangpiao','业务知识','良票业务说明','textarea','固定单笔上限为四张，填写知识不能放宽上限或授权自动拆单。'],
];
const at=(obj,path)=>path.split('.').reduce((value,key)=>value?.[key],obj);
const put=(obj,path,value)=>{const keys=path.split('.');let node=obj;for(const key of keys.slice(0,-1))node=node[key]??={};node[keys.at(-1)]=value;};
const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node;};
export function initBusinessSettings({apiFetch,toast}){
 const roots={business:document.querySelector('#page-business'),knowledge:document.querySelector('#page-knowledge')},inputs=new Map(),statuses=[],buttons=[];
 let config=null,busy=false,dirty=false,blocked=false,loaded=false;
 function sync(){for(const status of statuses)status.textContent=busy?'读取 / 保存中':blocked?'需重新读取核对':dirty?'有未保存修改':config?'已读取服务端配置':'未读取';for(const [button,kind]of buttons)button.disabled=busy||(kind==='save'&&(!dirty||blocked||!config));for(const input of inputs.values())input.disabled=busy||!config;}
 function problem(error){for(const root of Object.values(roots)){const box=root.querySelector('.business-error');box.textContent=error;box.hidden=!error;}}
 for(const [view,root]of Object.entries(roots)){
  root.classList.add('business-settings');root.replaceChildren();const heading=el('div','pricing-heading'),title=el('div');title.append(el('p','pricing-kicker','BUSINESS CONFIGURATION'),el('h1','',view==='knowledge'?'业务知识':'业务设置'),el('p','pricing-source','原店铺配置与当前 Runtime 共用，保存后用于后续处理'));const status=el('span','pricing-state','未读取');statuses.push(status);heading.append(title,status);
  const info=el('div','business-fixed-rule','良票每笔最多四张。五六张需求保留完整张数和已知座位，先沟通分单安排；不能截断、补造座位或自动拆单。这条约束同时由 Agent 和业务工具执行。');
  const toolbar=el('div','pricing-toolbar');for(const [label,kind] of [['重新读取','load'],['保存并生效','save']]){const button=el('button',kind==='save'?'pricing-button primary':'pricing-button',label);button.type='button';button.onclick=()=>kind==='save'?save():load(true);toolbar.append(button);buttons.push([button,kind]);}
  const error=el('p','business-error');error.hidden=true;error.setAttribute('role','alert');root.append(heading,info,toolbar,error);
  const groups=new Map();
  for(const [path,group,label,type,hint,min,max,step]of fields){if((group==='业务知识')!==(view==='knowledge'))continue;let section=groups.get(group);if(!section){section=el('section','business-group');section.append(el('h2','',group));const body=el('div','business-grid');section.append(body);groups.set(group,section);root.append(section);}
   const wrap=el('label','business-field'+(type==='textarea'?' wide':''));wrap.append(el('span','',label));let input=el(type==='textarea'?'textarea':type==='select'?'select':'input');input.id='setting-'+path.replaceAll('.','-');input.dataset.setting=path;
   if(type==='bool'){input.type='checkbox';wrap.classList.add('toggle');}else if(type==='number'){input.type='number';input.required=true;input.min=min;input.max=max;input.step=step||'1';}else if(type==='select'){for(const value of min){const option=el('option','',value);option.value=value;input.append(option);}}else{input.rows=group==='业务知识'?8:5;input.maxLength=group==='业务知识'?20000:path==='notices.paid_notice'?2000:6000;}
   input.addEventListener(type==='bool'||type==='select'?'change':'input',()=>{dirty=true;sync();});wrap.append(input);if(hint)wrap.append(el('small','',hint));section.querySelector('.business-grid').append(wrap);inputs.set(path,input);
  }
  if(view==='business')root.append(el('p','business-footnote','接待范围保持当前指定测试店铺和买家；本页不会扩大接待范围。自动采购、出票、发货及退款暂未通过本页开放。'));
 }
 async function request(method,body){const response=await apiFetch('api/business-settings',{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(45000)});let value;try{value=await response.json();}catch{throw Error('服务端未返回完整结果，请重新读取核对');}if(!response.ok||value.ok===false){const error=Error((value.problems||[]).join('；')||value.error||'读取失败');error.status=response.status;throw error;}return value;}
 function accept(value){if(!value?.values||typeof value.revision!=='string')throw Error('配置返回格式不完整');for(const [path,input]of inputs){const next=at(value.values,path);if(input.type==='checkbox')input.checked=next===true;else input.value=next??'';}config=value;dirty=false;blocked=false;loaded=true;problem('');}
 async function load(confirmDiscard=false){if(busy)return;if(confirmDiscard&&dirty&&!confirm('重新读取会放弃未保存修改，继续吗？'))return;busy=true;sync();try{accept(await request('GET'));}catch(error){problem(error.message);if(!config)loaded=false;}finally{busy=false;sync();}}
 async function save(){if(busy||!dirty||blocked||!config)return;const changes={};for(const [path,input]of inputs){if(!input.reportValidity())return;const next=input.type==='checkbox'?input.checked:input.type==='number'?Number(input.value):input.value;if(next!==at(config.values,path))put(changes,path,next);}if(!Object.keys(changes).length){dirty=false;sync();return;}busy=true;sync();try{accept(await request('POST',{revision:config.revision,changes}));toast('业务设置已保存，后续处理使用新配置');}catch(error){blocked=!error.status||error.status===409||error.status>=500;problem(error.message+(blocked?'；不会自动重发，请重新读取核对。':''));}finally{busy=false;sync();}}
 window.addEventListener('beforeunload',event=>{if(dirty||busy){event.preventDefault();event.returnValue='';}});sync();
 return {setVisible(value){if(value&&!loaded&&!busy)load();},hasUnsaved:()=>dirty||busy};
}
