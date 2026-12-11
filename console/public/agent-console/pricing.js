const clone = value => structuredClone(value);
const BASES = {estimated:'预估成本 ×（1 + 调整比例）', original:'成本 + 原价 × 调整比例',
  fixed_per_ticket:'每张成本 + 固定金额', cost_plus_fixed:'总成本 + 每张固定金额 × 张数'};
const CHANNELS = {'':'通用规则', LIANGPIAO:'仅良票', WANDA:'仅万达'};
export const NEW_PRICING_RULE = {name:'新良票规则',weight:0,enabled:true,channel:'LIANGPIAO',brands:[],
  seat_type:'ANY',hall_keywords:[],excluded_hall_keywords:[],fixed_cost_fen:null,original_discount_bps:null,
  minimum_price_fen:0,excluded_cinemas:[],time_start:'00:00:00',time_end:'23:59:59',price_left_yuan:0,
  price_right_yuan:999,quote_mode:'渠道预估价',method:'加法',markup_yuan:0,limit_yuan:0,capped:true,
  adjust:'不调整',tiers:[],basis:'estimated',rounding_fen:1,allow_rounding_below_cost:false,allow_friday_member_offer:false,created_seq:0};

export function pricingScaled(value, scale=100) {
  const places=String(scale).length-1, text=String(value).trim();
  if(!new RegExp('^-?\\d+(?:\\.\\d{1,'+places+'})?$').test(text)||text.length>40)throw Error('请输入数字，最多保留'+places+'位小数');
  const negative=text.startsWith('-'),[whole,decimal='']=text.replace(/^-/,'').split('.');
  const result=BigInt(whole)*BigInt(scale)+BigInt(decimal.padEnd(places,'0'));
  if(result>BigInt(Number.MAX_SAFE_INTEGER))throw Error('金额或比例过大');
  return Number(result)*(negative?-1:1);
}
export function pricingTierDescription(rule) {
  if(rule.basis==='original')return '折扣率 = 官方原价 ÷ 官方原价（恒100%）；售价 = 成本 + 官方原价 × 调整比例';
  if(rule.basis==='fixed_per_ticket')return '折扣率 = 整单成本 ÷ 整单官方原价；每张成本 + 该档固定金额，再按取整设置处理';
  if(rule.basis==='cost_plus_fixed')return '折扣率 = 整单成本 ÷ 整单官方原价；整单成本 + 每张固定金额 × 张数，再按取整设置处理';
  return '折扣率 = 整单成本 ÷ 整单官方原价；售价 = 成本 ×（1 + 调整比例）';
}
export function pricingTierDiagnostics(rule) {
  const errors=[],warnings=[],rows=rule.tiers||[],pct=v=>`${v/100}%`;
  if(!rows.length)return {errors,warnings};
  for(const [i,row] of rows.entries()){
    if(!Number.isSafeInteger(row.lower_bps)||!Number.isSafeInteger(row.upper_bps)||row.lower_bps<0||row.upper_bps>100000||row.lower_bps>=row.upper_bps)
      errors.push(`第${i+1}档：上下限须为0至1000%的有效区间，最多两位小数`);
  }
  if(errors.length)return {errors,warnings};
  const ordered=[...rows].sort((a,b)=>a.lower_bps-b.lower_bps);
  if(ordered[0].lower_bps>0)warnings.push(`未覆盖 ${pct(0)} 至 ${pct(ordered[0].lower_bps)}（不含上限）`);
  let end=ordered[0].upper_bps,closed=!!ordered[0].upper_inclusive;
  for(const row of ordered.slice(1)){
    if(row.lower_bps<end||row.lower_bps===end&&closed)errors.push(`分档区间重叠：${pct(row.lower_bps)}处有多个档位`);
    if(row.lower_bps>end)warnings.push(`未覆盖 ${pct(end)} 至 ${pct(row.lower_bps)}（${closed?'不含':'含'}下限，不含上限）`);
    if(row.upper_bps>end){end=row.upper_bps;closed=!!row.upper_inclusive;}
    else if(row.upper_bps===end)closed=closed||!!row.upper_inclusive;
  }
  if(!rows.some(r=>r.lower_bps<=10000&&(r.upper_bps>10000||r.upper_bps===10000&&r.upper_inclusive)))warnings.push('100%未覆盖：成本等于官方原价时无法命中分档');
  if(end<10000)warnings.push(`未覆盖 ${pct(end)} 至 100%`);
  if(rule.basis==='fixed_per_ticket'&&rows.some(r=>r.fixed_add_fen<0))warnings.push('固定加减先受成本加渠道费下限保护，减价可能被抵消；“允许取整后低于成本”只影响后续取整');
  return {errors,warnings};
}
export function pricingPatch(original, patch) { return {...clone(original),...clone(patch)}; }
function node(tag,cls,text){const item=document.createElement(tag);if(cls)item.className=cls;if(text!=null)item.textContent=String(text);return item;}
function button(text,cls='pricing-button'){const item=node('button',cls,text);item.type='button';return item;}
const fixedBasis=rule=>['fixed_per_ticket','cost_plus_fixed'].includes(rule.basis);
const pricingType=rule=>rule.original_discount_bps!=null?'原价 '+(rule.original_discount_bps/1000)+' 折'
  :rule.tiers?.length?'阶梯 · '+(BASES[rule.basis]||rule.basis):'预估成本 '+(rule.markup_yuan>=0?'+':'')+rule.markup_yuan+' 元 / 张';

export function initPricing({apiFetch,toast}){
  const root=document.querySelector('#page-pricing');if(!root)throw Error('PRICING_HOST_REQUIRED');root.classList.add('pricing');
  let config=null,rules=[],dirty=false,busy=false,visible=false,blocked=false,editing=null,editorDirty=false,previewBusy=false,draftVersion=0;
  const heading=node('div','pricing-heading'),intro=node('div');intro.append(node('p','pricing-kicker','PRICING RULES'),node('h1','','店铺报价规则'));
  const source=node('p','pricing-source','设置对客售价、采购限价与适用范围');intro.append(source);
  const state=node('span','pricing-state','未读取');heading.append(intro,state);
  const notice=node('p','pricing-notice','接口价格 → 店铺报价规则 → 对客售价。保存后用于后续万达、良票报价，已发送的报价保留原金额。');
  const toolbar=node('div','pricing-toolbar'),note=node('span','pricing-draft-note','修改后点击“保存并生效”');
  const add=button('新增规则','pricing-button primary'),reload=button('重新加载'),save=button('保存并生效','pricing-button primary');
  toolbar.append(note,add,reload,save);
  const problems=node('div','pricing-problems');problems.hidden=true;problems.setAttribute('role','alert');
  const list=node('div','pricing-list');
  const preview=node('section','pricing-preview'),previewHeader=node('div','pricing-preview-heading');
  previewHeader.append(node('h2','','报价试算'),node('span','','使用本页草稿核对价格，不产生订单'));
  const previewFields=node('div','pricing-preview-fields'),previewInputs={};
  for(const [key,label,value] of [['estimate_total_fen','预估总成本（元）','80'],['original_total_fen','官方总原价（元）','100'],['seat_count','张数','2']]){
    const wrap=node('label','',label),input=node('input');input.type='text';input.inputMode=key==='seat_count'?'numeric':'decimal';input.value=value;input.dataset.preview=key;wrap.append(input);previewFields.append(wrap);previewInputs[key]=input;
  }
  const previewButton=button('使用草稿试算'),previewOutput=node('div','pricing-preview-output','填写样例数据后试算，查看单价、总价和成本上限。');
  previewOutput.setAttribute('aria-live','polite');previewFields.append(previewButton);preview.append(previewHeader,previewFields,previewOutput);
  const previewScope=node('details','pricing-preview-scope');previewScope.append(node('summary','','适用范围（匹配指定院线、影院和影厅）'));
  const scopeFields=node('div','pricing-preview-fields');
  for(const [key,label] of [['brand','院线'],['cinema','影院'],['hall_name','影厅']]){
    const wrap=node('label','',label),input=node('input');input.type='text';input.maxLength=300;input.placeholder='可选';wrap.append(input);scopeFields.append(wrap);previewInputs[key]=input;
  }
  const seatWrap=node('label','','座位类型'),seatSelect=node('select');
  for(const [value,label] of [['','未指定'],['ANY','不限'],['MEMBER','会员座'],['NON_MEMBER','非会员座']]){const option=node('option','',label);option.value=value;seatSelect.append(option);}
  seatWrap.append(seatSelect);scopeFields.append(seatWrap);previewInputs.seat_type=seatSelect;previewScope.append(scopeFields);preview.insertBefore(previewScope,previewOutput);
  root.replaceChildren(heading,notice,toolbar,problems,list,preview);
  let editingIndex=null;
  const editor=createLegacyRuleEditor({onApply:result=>{if(editingIndex==null)rules.push(result);else rules[editingIndex]=result;markDirty();editorDirty=false;render();},onDirty:value=>{editorDirty=value;},onCancel:()=>{editorDirty=false;}});
  const dialog=editor.dialog,fields=editor.host;

  function showProblems(host,items){host.replaceChildren();host.hidden=!items?.length;for(const text of items||[])host.append(node('p','',text));}
  function markDirty(){dirty=true;draftVersion++;previewOutput.textContent='草稿已变化，请重新试算。';sync();}
  function sync(){
    state.textContent=busy?'正在保存 / 读取':blocked?'需重新核对':dirty?'有未生效修改':config?'已生效':'未读取';
    state.className='pricing-state'+(dirty||blocked?' amber':'');
    save.disabled=busy||!config||!dirty||blocked;add.disabled=busy||!config;reload.disabled=busy;
    editor.setBusy(busy);list.inert=busy;
    previewButton.disabled=busy||previewBusy||!config;
  }
  function render(){
    list.replaceChildren();
    if(!config){list.append(node('p','pricing-empty','请从鱼麦多插件入口读取规则。'));sync();return;}
    if(!rules.length)list.append(node('p','pricing-empty','尚无规则。新增规则后，保存到新版配置。'));
    const table=node('table','pricing-table'),head=node('thead'),header=node('tr');
    for(const caption of ['规则','适用范围','计价与限价','权重 / 状态','操作']){const cell=node('th','',caption);cell.scope='col';header.append(cell);}
    head.append(header);const body=node('tbody');table.append(head,body);if(rules.length)list.append(table);
    const order=rules.map((rule,index)=>({rule,index})).sort((a,b)=>(b.rule.weight||0)-(a.rule.weight||0)||(b.rule.created_seq||0)-(a.rule.created_seq||0));
    for(const {rule,index} of order){
      const card=node('tr','pricing-rule'+(rule.enabled?'':' disabled'));
      const top=node('div','pricing-rule-top'),label=node('label','pricing-enabled');
      const enabled=node('input');enabled.type='checkbox';enabled.checked=!!rule.enabled;enabled.disabled=busy;
      enabled.setAttribute('aria-label','启用规则 '+rule.name);enabled.onchange=()=>{rules[index]=pricingPatch(rule,{enabled:enabled.checked});markDirty();render();};label.append(enabled,node('span','',rule.enabled?'启用':'停用'));
      const title=node('h2','',rule.name||'未命名规则'),weight=node('span','pricing-weight','优先级 '+rule.weight);
      top.append(title);
      const summary=node('div','pricing-rule-summary');
      const shortList=(values,label,empty,unit)=>values?.length?label+' '+values.slice(0,3).join('、')+(values.length>3?' 等'+values.length+unit:''):empty;
      const scope=node('p','pricing-rule-scope',[shortList(rule.brands,'院线','院线不限','个院线'),
        shortList(rule.hall_keywords,'影厅含','影厅不限','个关键词'),
        shortList(rule.excluded_cinemas,'排除影院','','家影院'),rule.time_start+' — '+rule.time_end].filter(Boolean).join(' · '));
      const fullScope=node('details','pricing-scope-details');fullScope.append(node('summary','','查看完整范围'));
      for(const [label,values] of [['包含院线',rule.brands],['排除影院',rule.excluded_cinemas],['影厅包含',rule.hall_keywords],['影厅排除',rule.excluded_hall_keywords]]){
        if(values?.length)fullScope.append(node('p','',label+'（'+values.length+'项）：'+values.join('、')));
      }
      const actions=node('div','pricing-rule-actions');
      const mode=node('span','pricing-rule-mode',rule.quote_mode+' · '+(rule.adjust||'不调整'));
      const cap=node('span','pricing-rule-cap',rule.capped?'上游限价：成本 '+(rule.limit_yuan>=0?'+':'')+rule.limit_yuan+' 元 / 张':'上游不限价');
      const rounding=node('span','pricing-rule-rounding','取整粒度 '+rule.rounding_fen+' 分'+(rule.allow_rounding_below_cost?' · 允许低于成本':''));
      const edit=button('编辑'),remove=button('移除','pricing-button subtle');edit.disabled=remove.disabled=busy;
      edit.onclick=()=>openEditor(index);remove.onclick=()=>{if(!window.confirm('从当前草稿移除“'+rule.name+'”？保存后才生效。'))return;rules.splice(index,1);markDirty();render();};actions.append(edit,remove);
      const nameCell=node('td','pricing-name-cell'),scopeCell=node('td','pricing-scope-cell'),priceCell=node('td','pricing-price-cell'),statusCell=node('td','pricing-status-cell'),actionCell=node('td','pricing-action-cell');
      nameCell.append(top,node('span','pricing-channel',CHANNELS[rule.channel]||rule.channel));
      scopeCell.append(scope);if(fullScope.children.length>1)scopeCell.append(fullScope);
      summary.replaceChildren(node('strong','',pricingType(rule)));
      if(rule.tiers?.length){const values=[...new Set(rule.tiers.map(t=>fixedBasis(rule)?(t.fixed_add_fen>=0?'+':'')+(t.fixed_add_fen/100)+' 元 / 张':(t.adjustment_bps>=0?'+':'')+(t.adjustment_bps/100)+'%'))];summary.append(node('span','pricing-tier-value',values.slice(0,3).join(' / ')+(values.length>3?' 等'+values.length+'档':'')));}
      priceCell.append(summary,cap,mode,rounding);statusCell.append(weight,label);actionCell.append(actions);card.append(nameCell,scopeCell,priceCell,statusCell,actionCell);body.append(card);
    }
    sync();
  }
  function openEditor(index){
    if(busy||!config)return;editingIndex=index;
    const rule=index==null?{...clone(NEW_PRICING_RULE),created_seq:Math.max(0,...rules.map(r=>r.created_seq||0))+1}:rules[index];
    editor.open(rule,config).catch(error=>toast(error.message));
  }
  add.onclick=()=>openEditor(null);
  reload.onclick=()=>{if(dirty&&!window.confirm('重新读取会替换本页未保存的规则。继续核对服务端配置？'))return;load();};
  async function responseJson(response){let result;try{result=await response.json();}catch{throw Error('服务端未返回完整配置，请重新读取核对。');}
    if(!response.ok){const error=Error([401,403].includes(response.status)?'请从鱼麦多插件入口管理当前店铺的报价规则。':response.status===409?'配置已被其他页面更新，请重新加载后合并修改。':result.error||'请求未完成');error.status=response.status;error.problems=result.problems;throw error;}return result;}
  function accept(result){if(!result||typeof result.revision!=='string'||!Array.isArray(result.rules)||result.rules.some(r=>!r||typeof r!=='object'||Array.isArray(r)))throw Error('报价规则返回格式不完整，请重新读取核对。');config=result;rules=clone(result.rules);dirty=false;blocked=false;draftVersion++;source.textContent=(result.source==='legacy_import'?'已导入当前店铺旧规则':'新版独立报价配置')+' · 版本 '+result.revision;showProblems(problems,result.problems||[]);render();}
  async function request(path,options={}){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);try{return await apiFetch(path,{...options,signal:controller.signal});}finally{clearTimeout(timer);}}
  async function load(){if(busy)return;busy=true;sync();try{accept(await responseJson(await request('api/pricing')));}catch(error){showProblems(problems,[error.message,...(error.problems||[])]);if([401,403].includes(error.status)){config=null;rules=[];dirty=false;render();}}finally{busy=false;render();}}
  save.onclick=async()=>{if(busy||!dirty||blocked||!config)return;busy=true;sync();
    try{const result=await responseJson(await request('api/pricing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:config.revision,rules:clone(rules)})}));accept(result);toast('报价规则已保存到新版配置并生效');}
    catch(error){if(error.status===409||!error.status||error.status>=500)blocked=true;if([401,403].includes(error.status)){config=null;rules=[];dirty=false;}showProblems(problems,[error.message,...(error.problems||[]),...(blocked?['不会自动重发，请重新加载核对后再保存。']:[])]);}
    finally{busy=false;sync();render();}};
  previewButton.onclick=async()=>{if(previewBusy||busy||!config)return;const version=draftVersion;previewBusy=true;sync();
    try{const count=Number(previewInputs.seat_count.value);if(!Number.isInteger(count)||count<1||count>6)throw Error('试算张数须为1至6');
      const payload={rules:clone(rules),estimate_total_fen:pricingScaled(previewInputs.estimate_total_fen.value),original_total_fen:pricingScaled(previewInputs.original_total_fen.value),seat_count:count};
      for(const key of ['brand','cinema','hall_name','seat_type'])if(previewInputs[key].value.trim())payload[key]=previewInputs[key].value.trim();
      if(payload.estimate_total_fen<0||payload.original_total_fen<0)throw Error('试算总金额不能为负数');
      const output=await responseJson(await request('api/pricing/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}));
      if(version!==draftVersion){previewOutput.textContent='草稿已变化，请重新试算。';return;}
      const result=output.result;if(!result||typeof result!=='object')throw Error('试算结果不完整，请重试。');
      previewOutput.replaceChildren();const summary=node('div','pricing-price-cards');
      const amount=value=>Number.isSafeInteger(value)?'¥'+(value/100).toFixed(2):'待核实';
      for(const [label,value] of [['每张售价',amount(result.unit_price_fen)],['总售价',amount(result.total_price_fen)],
        ['上游总限价',result.max_price_fen==null?'未设置':amount(result.max_price_fen)],['命中规则',result.rule_name||'未命中规则'],
        ['是否兜底',typeof result.pricing_rule_id==='string'?(result.pricing_rule_id?'否 · 已命中':'是 · 按成本兜底'):'待核实']]){
        const card=node('div');card.append(node('span','',label),node('strong','',value));summary.append(card);
      }
      previewOutput.append(summary,node('p','pricing-help','仅为当前样例试算，不代表实时场次价格。'));
      if(result.notes?.length){const detail=node('details','pricing-preview-notes');detail.append(node('summary','','查看试算说明'));for(const note of result.notes)detail.append(node('p','',note));previewOutput.append(detail);}
    }catch(error){previewOutput.textContent=[error.message,...(error.problems||[])].join('\n');}finally{previewBusy=false;sync();}};
  const beforeUnload=event=>{if(dirty||editorDirty||busy){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',beforeUnload);
  render();return {setVisible(value){visible=value;if(visible&&!config&&!busy)load();},destroy(){window.removeEventListener('beforeunload',beforeUnload);dialog.remove();}};
}

const LEGACY_RULE_HTML="<div class=\"modal\" id=\"modal\" hidden>\n  <div class=\"modal-panel rules-modal\">\n    <div class=\"modal-head\">\n      <h3 id=\"m-title\">新增规则</h3>\n      <button class=\"btn\" id=\"m-close\">关闭</button>\n    </div>\n    <div class=\"modal-body\">\n      <div class=\"rf-grid\">\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label required\">规则名称</label>\n          <input type=\"text\" id=\"f-name\" class=\"text-input rf-wide\" maxlength=\"50\" placeholder=\"规则名称\">\n        </div>\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label required\">规则权重</label>\n          <input type=\"number\" id=\"f-weight\" class=\"num-input rf-wide\" step=\"1\" value=\"0\" placeholder=\"规则权重\">\n          <div class=\"rf-help\">数字越大越优先，相同权重时优先使用最新添加的规则</div>\n        </div>\n\n        <div class=\"rf-item rf-span2\">\n          <label class=\"rf-label\">报价路线</label>\n          <select id=\"f-channel\" class=\"text-input rf-wide\">\n            <option value=\"\">通用规则（两条路线均可匹配）</option>\n            <option value=\"WANDA\">万达路线</option>\n            <option value=\"LIANGPIAO\">良票路线（排除万达路线）</option>\n          </select>\n          <div class=\"rf-help\" id=\"route-help\"></div>\n        </div>\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label\" for=\"f-seat-type\">座位类型</label>\n          <select id=\"f-seat-type\" class=\"text-input rf-wide\"></select>\n          <div class=\"rf-help\">万达未选座按会员座询价；已选座按官方座位标识判断。会员优惠价不等于会员座。混合或无法核实的座位需分别核价。</div>\n        </div>\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label\">包含影厅关键词</label>\n          <input type=\"text\" id=\"f-halls\" class=\"text-input rf-wide\" placeholder=\"如 VIP，多个用逗号分隔\">\n          <div class=\"rf-help\">匹配接口返回的厅名；多个词任意一个命中即可，不区分大小写。</div>\n        </div>\n        <div class=\"rf-item\">\n          <label class=\"rf-label\">排除影厅关键词</label>\n          <input type=\"text\" id=\"f-excluded-halls\" class=\"text-input rf-wide\" placeholder=\"如 VIP\">\n          <div class=\"rf-help\">普通万达规则可排除 VIP，交由专用规则报价。</div>\n        </div>\n        <div class=\"rf-item\">\n          <label class=\"rf-label\">售价计算</label>\n          <select id=\"f-calculation\" class=\"text-input rf-wide\">\n            <option value=\"standard\">现有加减 / 分档</option>\n            <option value=\"original_discount\">官方原价 × 折扣</option>\n          </select>\n        </div>\n        <div class=\"rf-item\" id=\"f-discount-row\" hidden>\n          <label class=\"rf-label\">原价折扣（折）</label>\n          <input type=\"number\" id=\"f-original-discount\" class=\"num-input rf-wide\" min=\"0.001\" max=\"10\" step=\"0.001\" placeholder=\"如 8.9\">\n        </div>\n        <div class=\"rf-item\">\n          <label class=\"rf-label\">固定预估成本（元 / 张，可留空）</label>\n          <input type=\"number\" id=\"f-fixed-cost\" class=\"num-input rf-wide\" min=\"0.01\" step=\"0.01\" placeholder=\"留空使用接口成本\">\n          <div class=\"rf-help\">仅万达路线支持；填写后仍须核实具体座位、余座与官方原价。</div>\n        </div>\n        <div class=\"rf-item\" id=\"f-floor-row\" hidden>\n          <label class=\"rf-label\">最低售价（元 / 张）</label>\n          <input type=\"number\" id=\"f-minimum-price\" class=\"num-input rf-wide\" min=\"0\" step=\"0.01\" value=\"0\">\n          <div class=\"rf-help\">折扣售价不低于此金额和成本。</div>\n        </div>\n\n        <div class=\"rf-item rf-span2\">\n          <label class=\"rf-label\">包含院线（可选限制）</label>\n          <div class=\"brand-actions\"><button type=\"button\" class=\"btn\" id=\"brands-all\">全选院线</button><button type=\"button\" class=\"btn\" id=\"brands-clear\">清空选择</button><span id=\"brands-count\" role=\"status\"></span></div>\n          <div class=\"chips-box\" id=\"f-brands\"></div>\n          <div class=\"rf-help\" id=\"brands-help\"></div>\n        </div>\n\n        <div class=\"rf-item rf-span2\">\n          <label class=\"rf-label\">排除影院</label>\n          <div class=\"chips-box\" id=\"f-excluded\"></div>\n          <input type=\"text\" id=\"f-exclude-input\" class=\"text-input\" placeholder=\"输入影院名后回车添加\">\n        </div>\n\n        <div class=\"rf-item rf-span2\">\n          <label class=\"rf-label required\">生效时间段</label>\n          <span class=\"inline\">\n            <input type=\"time\" id=\"f-time-start\" class=\"text-input\" step=\"1\" value=\"00:00:00\">\n            <em>—</em>\n            <input type=\"time\" id=\"f-time-end\" class=\"text-input\" step=\"1\" value=\"23:59:59\">\n          </span>\n          <div class=\"rf-help\">支持跨零点，例如 23:00 - 08:00</div>\n        </div>\n\n        <div class=\"rf-item rf-span2\">\n          <label class=\"rf-label\">报价出票模式\n            <!-- ★ 对齐 V5 弹窗：这一项后面有红色 ? 图标。\n                 为什么值得有：这个选择直接决定调良票 API 时传 FIXED 还是 LIMIT。\n                 传错了，「报价即成交价」就变成「报价只是上限」——\n                 买家看到的价可能兑现不了。这句话要能随手看到。 -->\n            <i class=\"tip-required\" title=\"渠道一口价 → priceMode=FIXED（一口价）：报价即成交价，确定。\n渠道预估价 → priceMode=LIMIT（限价）：报价是上限，实际由上游竞价后确定，建议同时设「单张限价」兜底。\n场景预估价：平台标注维护中，暂不支持。\n万达专用报价：成本取【万达座位图的会员价】（area[].wPlusActivity.price）。\n  ★ 没圈座位也能报价 —— 那代表买家要会员座位，取「W+专享」区的会员价。\n  加价 / 动态折扣 / 取整方式和别的规则一样，只是把渠道标清楚。\n  ★ 下单走出票系统的订单集成接口，不走良票。\">?</i>\n          </label>\n          <div class=\"radio-group\" id=\"f-quote-mode\"></div>\n          <div class=\"rf-help\" id=\"quote-mode-help\"></div>\n        </div>\n\n        <div class=\"rf-item rf-span2\">\n          <label class=\"rf-label\">猫淘价</label>\n          <span class=\"inline\">\n            <input type=\"text\" id=\"f-price-left\" class=\"text-input narrow\" value=\"0\" placeholder=\"原价左区间\">\n            <em>—</em>\n            <input type=\"text\" id=\"f-price-right\" class=\"text-input narrow\" value=\"999\" placeholder=\"原价右区间\">\n          </span>\n          <div class=\"rf-help\">例：设置 0 - 999，判断方式为 0 ≤ 原价 &lt; 999</div>\n        </div>\n\n\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label\">报价方式</label>\n          <select id=\"f-method\" class=\"text-input rf-wide\"></select>\n        </div>\n\n        <!-- ★★ 报价金额 和 分档表 是【互斥】的 —— 对齐 V5 的弹窗行为。\n             V5 里选了「动态折扣」，「报价金额」整个不显示，只留「单张限价」。\n             我原来两个同时显示：分档表已经算出价了，报价金额还在旁边，\n             既混乱又误导（用户不知道该填哪个）。 -->\n        <div class=\"rf-item\" id=\"f-markup-row\">\n          <label class=\"rf-label required\">报价金额</label>\n          <span class=\"input-group\">\n            <span class=\"group-addon\">预估成本 <b class=\"plus\">+</b></span>\n            <input type=\"text\" id=\"f-markup\" class=\"group-input\" value=\"0\">\n            <span class=\"group-suffix\">元</span>\n          </span>\n          <div class=\"rf-help\">★ 报给买家的价</div>\n        </div>\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label required\">单张限价\n            <!-- ★ 对齐票达人：这个 tooltip 挂在「单张限价」上，写的是\n                 「折扣率=预估价格/原价」。★ 核对过我实现的口径一致：\n                 折扣率 = base × 10000 / original，estimated 时 base 就是预估成本。\n                 （票达人叫「预估价格」，我叫「预估成本」，同一个东西两种叫法。） -->\n            <i class=\"tip-required\" title=\"折扣率 = 预估价格 / 原价\n\n预估价格就是截图报价里的「预估成本」。\n例：成本 34.62 元、官方原价 38.90 元 → 折扣率 = 34.62/38.90 = 88.99%\n     → 落到 85%-90% 那一档，按该档的比例加价或减价。\">?</i>\n          </label>\n          <span class=\"input-group\">\n            <span class=\"group-addon\">预估成本 <b class=\"plus\">+</b></span>\n            <input type=\"text\" id=\"f-limit\" class=\"group-input\" value=\"0\">\n            <span class=\"group-suffix\">元</span>\n          </span>\n          <!-- ★ 用词纠正：这个数是【总限价】。\n               良票-接入规格.md:232「maxPrice | 总限价（分，数字）」，\n               而代码算的是 (成本单张 + M) × 座位数 —— 本来就是总价。\n               标签原来写「单张限价」会让人以为要填单张的价。 -->\n          <div class=\"rf-help\">★ 给上游的<b>总</b>限价（成本+M 再×座位数），必须 ≥ 报价总额</div>\n        </div>\n\n        <!-- ================================================== 分档报价 -->\n        <!-- ★★ 这张表对应 V5 弹窗里的「动态报价加法」。\n             报价方式选「动态折扣」时才显示；选「加法」时整块隐藏 ——\n             和 V5 一致。原来一直显示，会让人以为两个都要填。 -->\n        <!-- ★ rf-span2：分档表【必须跨两列】。\n             它是 5 列的表格，挤在单栏（约 300px）里会：① 「报价调整类型」\n             被压到旁边跟它重叠；② 比例列的 % 和 ± 按钮叠在一起。\n             这是栅格布局的常识 —— 表格这类宽内容不能塞进单栏。 -->\n        <div class=\"rf-item rf-span2 rf-tier-block\" id=\"f-tier-block\" hidden>\n          <label class=\"rf-label\" id=\"f-tier-title\">分档报价</label>\n          <!-- ★★ 「折扣率按」这个下拉【藏起来】—— 票达人和 V5 的弹窗里都没有它。\n               票达人那张表只有四列：折扣率大于等于 / 折扣率小于 / 比例 / 操作，\n               折扣率的算法是固定的（预估成本 ÷ 官方原价）。\n               ★ 元素保留在 DOM 里、默认 estimated，因为代码还要读它的值\n                 （以后接万达会员价那种 fixed_per_ticket 才用得上）。\n                 藏 ≠ 删，删了 JS 会取到空值。 -->\n          <div class=\"tier-basis-row\" hidden>\n            <select id=\"f-basis\" class=\"text-input\"></select>\n          </div>\n          <table class=\"tier-table\">\n            <thead>\n              <tr>\n                <th>折扣率大于等于（%）</th>\n                <th>折扣率上限（%）</th>\n                <th id=\"f-tier-col3\">比例</th>\n                <th>+ / −</th>\n                <th>操作</th>\n              </tr>\n            </thead>\n            <tbody id=\"f-tiers\"></tbody>\n          </table>\n          <div class=\"tier-actions\">\n            <button type=\"button\" class=\"btn-ghost\" id=\"f-tier-add\">添加一档</button>\n            <span class=\"tier-help\" id=\"f-tier-help\"></span>\n          </div>\n        </div>\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label\">报价调整类型</label>\n          <select id=\"f-adjust\" class=\"text-input rf-wide\"></select>\n          <label><input type=\"checkbox\" id=\"f-allow-rounding-loss\"> 允许取整后低于成本</label>\n        </div>\n\n        <div class=\"rf-item\">\n          <label class=\"rf-label\">是否限价</label>\n          <div class=\"radio-group\" id=\"f-capped\"></div>\n        </div>\n\n        <div class=\"rf-item rf-span2\">\n          <label class=\"rf-label\">启用状态</label>\n          <button class=\"switch\" id=\"f-enabled\" type=\"button\" role=\"switch\"></button>\n        </div>\n      </div>\n\n      <div class=\"rule-preview\" id=\"rule-preview\"></div>\n\n      <div class=\"m-actions\">\n        <button class=\"btn primary\" id=\"m-save\">保存并生效</button>\n        <button class=\"btn\" id=\"m-cancel\">取 消</button>\n        <span class=\"m-status\" id=\"m-status\"></span>\n      </div>\n    </div>\n  </div>\n</div>";
// Extracted from the current deployed plugin rule editor. Source hashes are in the migration manifest.
// Only mounting, data transport and lossless draft merging are adapted; no old page boot/API handlers.
function createLegacyRuleEditor({onApply,onDirty,onCancel}){
 const dialog=node('dialog','pricing-editor legacy-pricing-host'),host=node('div');dialog.append(host);document.body.append(dialog);
 dialog.setAttribute('aria-label','编辑报价规则');
 const root=host.attachShadow({mode:'open'});
 const style=document.createElement('link');style.rel='stylesheet';style.href=new URL('legacy-rule-editor.css',import.meta.url).href;
 const ready=new Promise((resolve,reject)=>{style.onload=resolve;style.onerror=()=>reject(Error('旧版规则编辑样式加载失败'));});root.append(style);const template=document.createElement('template');template.innerHTML=LEGACY_RULE_HTML;root.append(template.content.cloneNode(true));
 const $=(selector,scope=root)=>scope.querySelector(selector),$$=(selector,scope=root)=>Array.from(scope.querySelectorAll(selector));
 const esc=value=>String(value??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
 const yuan=value=>`${Number(value).toFixed(2)} 元`;
 const DEFAULT_RULE=NEW_PRICING_RULE;
 let DATA=null,RULES=[],EDIT_INDEX=0,BUSY=false,original=null,initial=null;
 function syncRouteHelp(){
  const wanda=$('#f-channel').value==='WANDA';
  $('#route-help').textContent=wanda?'万达已核实的接口价格按本店规则计算；已发送报价保留原规则和金额。':'本页规则用于良票询价，接口预估采购价经本店规则计算为对客售价。';
  fridayField.hidden=!wanda;
  fridayInput.disabled=!wanda;
 }
 function saveRule(){
  if(BUSY)return;
  try{
   const invalid=$('input:invalid');if(invalid){invalid.reportValidity();throw Error('请核对输入数值的范围和精度');}
   const current=collectForm();if(!current.name)throw Error('请填写规则名称');
   const tierErrors=pricingTierDiagnostics(current).errors;if(tierErrors.length)throw Error(tierErrors.join('；'));
   const patch={};for(const [key,value] of Object.entries(current))if(JSON.stringify(value)!==JSON.stringify(initial[key]))patch[key]=value;
   if(patch.tiers)patch.tiers=current.tiers.map((tier,index)=>{const clean={...TIERS[index],...tier};delete clean._fixedSign;delete clean._ratioSign;return clean;});
   for(const [key,value] of Object.entries(patch))if(typeof value==='number'&&!Number.isFinite(value))throw Error('数值无效：'+key);
   onApply(pricingPatch(original,patch));dialog.close();
  }catch(error){$('#m-status').textContent=error.message;}
 }
function fillSelect(sel, options, current, labels = null) {
  // ★ labels 可选，形如 { value: 显示名 }。
  //   为什么需要：分档的计价基数 value 是英文（estimated/original/…），
  //   直接显示英文运营看不懂；但存回后端必须是英文（后端按它分支）。
  sel.innerHTML = options.map(o => {
    const text = labels && labels[o] ? labels[o] : o;
    return `<option value="${esc(o)}"${o === current ? ' selected' : ''}>${esc(text)}</option>`;
  }).join('');
}

function fillRadio(box, options, current, disabled = [], values = null) {
  box.innerHTML = options.map((o, i) => {
    const val = values ? values[i] : o;
    const off = disabled.includes(o);
    return `<label class="${off ? 'disabled' : ''}">
      <input type="radio" name="${box.id}" value="${esc(String(val))}"
             ${val === current ? 'checked' : ''} ${off ? 'disabled' : ''}>${esc(o)}</label>`;
  }).join('');
}

function readRadio(box) {
  const el = $(`input[name="${box.id}"]:checked`, box);
  if (!el) return null;
  const raw = el.value;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return raw;
}

function openModal(index) {
  if (BUSY || !DATA) return;
  EDIT_INDEX = index;
  const rule = index === null
    ? { ...DEFAULT_RULE, created_seq: Math.max(0, ...RULES.map(r => r.created_seq || 0)) + 1 }
    : RULES[index];

  $('#m-title').textContent = index === null ? '新增规则' : `编辑规则 · ${rule.name}`;

  $('#f-name').value = rule.name || '';
  $('#f-weight').value = rule.weight ?? 0;
  $('#f-time-start').value = normTime(rule.time_start);
  $('#f-time-end').value = normTime(rule.time_end);
  $('#f-price-left').value = rule.price_left_yuan ?? 0;
  $('#f-price-right').value = rule.price_right_yuan ?? 999;
  $('#f-markup').value = rule.markup_yuan ?? 0;
  $('#f-limit').value = rule.limit_yuan ?? 0;

  fillSelect($('#f-method'), DATA.options.methods, rule.method);
  // ★ 回填生效渠道（老规则没这字段 → 空串 = 不限渠道）
  if ($('#f-channel')) $('#f-channel').value = rule.channel || '';
  fridayInput.checked = rule.allow_friday_member_offer === true;
  $('#f-channel').onchange = syncRouteHelp;
  fillSelect($('#f-seat-type'), DATA.options.seat_types || ['ANY','MEMBER','NON_MEMBER'], rule.seat_type || 'ANY',
    DATA.options.seat_type_labels || {ANY:'不限座位类型',MEMBER:'会员座位',NON_MEMBER:'非会员座位'});
  syncRouteHelp();
  $('#f-halls').value = (rule.hall_keywords || []).join('，');
  $('#f-excluded-halls').value = (rule.excluded_hall_keywords || []).join('，');
  $('#f-calculation').value = rule.original_discount_bps == null ? 'standard' : 'original_discount';
  $('#f-original-discount').value = rule.original_discount_bps == null ? '' : rule.original_discount_bps / 1000;
  $('#f-fixed-cost').value = rule.fixed_cost_fen == null ? '' : rule.fixed_cost_fen / 100;
  $('#f-minimum-price').value = (rule.minimum_price_fen || 0) / 100;
  $('#f-calculation').onchange = () => { syncMethodRows(); updatePreview(); };
  // ★ 报价方式一变就切换显隐（加法 ↔ 动态折扣）
  $('#f-method').onchange = changePricingMethod;
  fillSelect($('#f-adjust'), DATA.options.adjusts, rule.adjust);
  $('#f-allow-rounding-loss').checked = rule.allow_rounding_below_cost === true;
  $('#f-allow-rounding-loss').onchange = () => { renderTiers(); updatePreview(); };
  fillRadio($('#f-quote-mode'), DATA.options.quote_modes, rule.quote_mode,
            DATA.options.quote_mode_disabled);
  fillRadio($('#f-capped'), ['启用限价', '不启用限价'], rule.capped, [], [true, false]);

  // 分档报价表
  if ($('#f-basis')) {
    fillSelect($('#f-basis'), DATA.options.bases, rule.basis || 'estimated',
               DATA.options.basis_labels);
    $('#f-basis').onchange = () => { renderTiers(); updatePreview(); };
  }
  TIERS = (rule.tiers || []).map(r => ({ ...r }));
  initPricingMethodDrafts();
  renderTiers();
  syncMethodRows();
  if ($('#f-tier-add')) $('#f-tier-add').onclick = addTier;

  $('#f-enabled').classList.toggle('on', !!rule.enabled);
  $('#f-enabled').setAttribute('aria-checked', String(!!rule.enabled));

  renderBrands(rule.brands || []);
  renderExcluded(rule.excluded_cinemas || []);
  wireOnce();
  updatePreview();
  $('#m-status').textContent = '';
  $('#modal').hidden = false;
}

function normTime(t) {
  const parts = String(t || '00:00:00').split(':');
  while (parts.length < 3) parts.push('00');
  return parts.map((p, i) => i === 0 ? p.padStart(2, '0')
    : String(p).padStart(2, '0').slice(0, 2)).join(':');
}

/* 院线：全集里勾选 */
function renderBrands(selected) {
  const box = $('#f-brands');
  const all = [...new Set([...selected, ...(DATA.brands || [])])];
  $('#brands-help').textContent =
    `共 ${all.length} 条院线可选 · 已选择报价路线时可留空；勾选后会进一步限制该路线的院线范围`;
  box.innerHTML = all.map(b => {
    const on = selected.includes(b);
    return `<span class="chip ${on ? '' : 'off'}" data-brand="${esc(b)}">
      <button type="button" data-toggle="${esc(b)}">${on ? '✓' : '+'}</button>${esc(b)}</span>`;
  }).join('');
  // ★★★ 2026-10-14 店主：「点击影院名字也可以添加/删除　没必要必须点击加号」
  //   原来只有那个 <button>（+ / ✓）挂了 click —— 点院线名字没反应，
  //   而名字占的面积大得多，所以用起来像"点不动"。
  //   ★ 修法：把 click 挂到【整个 chip】上，名字和按钮都能点。
  //     按钮保留（它是"能点"的视觉提示），但不再是唯一热区。
  $$('#f-brands .chip', box).forEach(chip => {
    chip.onclick = () => toggleBrand(chip);
  });

  const updateCount = () => { $('#brands-count').textContent = `已选 ${currentBrands().length} / ${all.length} 条院线`; };
  const selectAll = selected => {
    $$('#f-brands .chip').forEach(chip => {
      chip.classList.toggle('off', !selected);
      chip.querySelector('[data-toggle]').textContent = selected ? '✓' : '+';
    });
    updateCount(); updatePreview();
  };
  $('#brands-all').onclick = () => selectAll(true);
  $('#brands-clear').onclick = () => selectAll(false);
  updateCount();
  function toggleBrand(chip) {
    const on = !chip.classList.contains('off');
    chip.classList.toggle('off', on);
    const btn = chip.querySelector('[data-toggle]');
    if (btn) btn.textContent = on ? '+' : '✓';
    updateCount(); updatePreview();
  }
}

function currentBrands() {
  return $$('#f-brands .chip').filter(c => !c.classList.contains('off'))
    .map(c => c.dataset.brand);
}

/* 排除影院：自由输入 */
function renderExcluded(list) {
  const box = $('#f-excluded');
  box.innerHTML = list.map(name =>
    `<span class="chip" data-cinema="${esc(name)}">
      <button type="button" data-rm="${esc(name)}">×</button>${esc(name)}</span>`).join('');
  // ★★ 2026-10-14：和上面的院线一样 —— 点整块都能删，
  //   不再只有那个小小的 × 能点（店主："点击影院名字也可以添加/删除"）。
  $$('#f-excluded .chip', box).forEach(chip => {
    chip.onclick = () => { chip.remove(); updatePreview(); };
  });
}

function currentExcluded() {
  return $$('#f-excluded .chip').map(c => c.dataset.cinema);
}

/* 事件只绑一次 */
let wired = false;
function wireOnce() {
  if (wired) return;
  wired = true;

  $('#m-close').onclick = $('#m-cancel').onclick = () => { if (!BUSY) $('#modal').hidden = true; };
  $('#f-enabled').onclick = () => {
    const on = !$('#f-enabled').classList.contains('on');
    $('#f-enabled').classList.toggle('on', on);
    $('#f-enabled').setAttribute('aria-checked', String(on));
    updatePreview();
  };

  // 排除影院：回车或点"添加"
  const addExclude = () => {
    const input = $('#f-exclude-input');
    const name = input.value.trim();
    if (!name) return;
    if (currentExcluded().includes(name)) { input.value = ''; return; }
    const box = $('#f-excluded');
    box.insertAdjacentHTML('beforeend',
      `<span class="chip" data-cinema="${esc(name)}">
        <button type="button" data-rm="${esc(name)}">×</button>${esc(name)}</span>`);
    $$('[data-rm]', box).forEach(btn => btn.onclick = () => {
      btn.closest('.chip').remove(); updatePreview();
    });
    input.value = '';
    updatePreview();
  };
  $('#f-exclude-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); addExclude(); }
  });
  const addLink = document.createElement('a');
  addLink.className = 'rt-link';
  addLink.textContent = '添加';
  addLink.classList.add('legacy-exclude-add');
  addLink.onclick = addExclude;
  $('#f-exclude-input').after(addLink);

  // 任何输入都重算预览
  ['f-name', 'f-weight', 'f-time-start', 'f-time-end', 'f-price-left', 'f-price-right',
   'f-markup', 'f-limit', 'f-method', 'f-adjust', 'f-seat-type', 'f-halls', 'f-excluded-halls',
   'f-original-discount', 'f-fixed-cost', 'f-minimum-price'].forEach(id => {
    $('#' + id).addEventListener('input', updatePreview);
    $('#' + id).addEventListener('change', updatePreview);
  });
  $$('#f-quote-mode input, #f-capped input').forEach(i =>
    i.addEventListener('change', updatePreview));

  $('#m-save').onclick = saveRule;
}

/* ============================================================ 预览
   ★ 把数字翻成人话。规则配错时下单会被 300005 拒，
     与其等下单失败，不如在这里先看出来。 */
function collectForm() {
  const discount = $('#f-calculation').value === 'original_discount';
  const keywords = value => value.split(/[,，、\n]/).map(s => s.trim()).filter(Boolean);
  return {
    name: $('#f-name').value.trim(),
    weight: Number($('#f-weight').value || 0),
    enabled: $('#f-enabled').classList.contains('on'),
    brands: currentBrands(),
    excluded_cinemas: currentExcluded(),
      // ★ 生效渠道：留空 = 按院线匹配（老行为）
      channel: $('#f-channel') ? $('#f-channel').value : '',
    seat_type: $('#f-seat-type').value || 'ANY',
    hall_keywords: keywords($('#f-halls').value),
    excluded_hall_keywords: keywords($('#f-excluded-halls').value),
    fixed_cost_fen: $('#f-fixed-cost').value.trim() === '' ? null : Math.round(Number($('#f-fixed-cost').value) * 100),
    original_discount_bps: discount ? Math.round(Number($('#f-original-discount').value) * 1000) : null,
    minimum_price_fen: discount ? Math.round(Number($('#f-minimum-price').value || 0) * 100) : 0,
    time_start: $('#f-time-start').value || '00:00:00',
    time_end: $('#f-time-end').value || '23:59:59',
    price_left_yuan: Number($('#f-price-left').value || 0),
    price_right_yuan: Number($('#f-price-right').value || 0),
    quote_mode: discount ? '渠道一口价' : readRadio($('#f-quote-mode')) || '渠道预估价',
    method: $('#f-method').value,
    markup_yuan: discount ? 0 : Number($('#f-markup').value || 0),
    limit_yuan: discount ? 0 : Number($('#f-limit').value || 0),
    capped: discount ? false : readRadio($('#f-capped')) === true,
    adjust: discount ? '不调整' : $('#f-adjust').value,
    allow_rounding_below_cost: !discount && $('#f-allow-rounding-loss').checked,
    allow_friday_member_offer: $('#f-channel').value === 'WANDA' && fridayInput.checked,
    rounding_fen: EDIT_INDEX === null ? 1 : (RULES[EDIT_INDEX].rounding_fen || 1),
    tiers: discount ? [] : readTiers(),
    basis: $('#f-basis') ? $('#f-basis').value : 'estimated',
    created_seq: EDIT_INDEX === null
      ? Math.max(0, ...RULES.map(r => r.created_seq || 0)) + 1
      : RULES[EDIT_INDEX].created_seq,
  };
}


/* ============================================================ 分档报价表 */
/* ★★ 这张表就是票达人弹窗里的「动态报价加法」。
     折扣率 = 两个金额的比值（见后端 discount_bps_of）：
       basis=estimated → 折扣率 = 预估成本 / 官方原价
       basis=original  → 折扣率 = 原价 / 原价 = 恒 100%
     比例带符号：+ 加价，− 减价。V5 里就是 adjustment_bps 的正负。 */

const BASIS_HELP = {
  original: '折扣率 = 原价/原价 = 恒 100%，比例乘在【原价】上',
  estimated: '折扣率 = 预估成本/官方原价，比例乘在【成本】上',
  fixed_per_ticket: '每张固定加价（分），不用比例',
  cost_plus_fixed: '整单固定加价（分），不用比例',
};

let TIERS = [];
let METHOD_DRAFTS = {};
let ACTIVE_METHOD = 'add';
let METHOD_NOTICE = '';

function dynamicMethod(method) {
  return method === '动态折扣' || method === '动态折扣加法';
}

function initPricingMethodDrafts() {
  METHOD_DRAFTS = {};
  METHOD_NOTICE = '';
  // Older rules may say dynamic while their actual calculation is fixed.
  // Show the real calculation without converting any saved money to a ratio.
  if (TIERS.length) $('#f-method').value = isFixedBasis() ? '加法' : '动态折扣';
  ACTIVE_METHOD = dynamicMethod($('#f-method').value) ? 'ratio' : 'add';
}

function changePricingMethod() {
  const next = dynamicMethod($('#f-method').value) ? 'ratio' : 'add';
  if (next !== ACTIVE_METHOD) {
    METHOD_DRAFTS[ACTIVE_METHOD] = {
      basis: $('#f-basis').value,
      tiers: TIERS.map(row => ({ ...row })),
    };
    const draft = METHOD_DRAFTS[next];
    if (draft) {
      $('#f-basis').value = draft.basis;
      TIERS = draft.tiers.map(row => ({ ...row }));
      METHOD_NOTICE = '';
    } else {
      $('#f-basis').value = next === 'ratio' ? 'estimated' : 'fixed_per_ticket';
      const intervals = TIERS.length ? TIERS : [{ lower_bps: 0, upper_bps: 10000, upper_inclusive: true }];
      TIERS = intervals.map(row => ({
        lower_bps: row.lower_bps, upper_bps: row.upper_bps,
        upper_inclusive: !!row.upper_inclusive,
        adjustment_bps: 0, fixed_add_fen: 0,
      }));
      METHOD_NOTICE = next === 'ratio'
        ? '已切换为按成本比例加减，比例从 0% 开始，请填写各档比例；原固定金额未转换。'
        : '已切换为每张固定加减，金额从 0 分开始，请填写各档金额；原比例未转换。';
    }
    ACTIVE_METHOD = next;
  }
  renderTiers();
  syncMethodRows();
  updatePreview();
}

// ★★ 报价方式决定显示哪一块 —— 对齐 V5 弹窗的互斥行为：
//     加法      → 显示「报价金额（预估成本 + N 元）」，隐藏分档表
//     动态折扣  → 隐藏「报价金额」，显示「动态报价加法（分档表）」
//
//   ★ 为什么必须互斥（不是"可读性问题"）：
//     两条路都会算出"报给买家的价"。同时显示时运营不知道哪个生效，
//     而后端是【分档优先】—— 填了报价金额却不生效，最容易被误以为生效。
//     我原来两个都显示，就是这个毛病。
function methodNeedsTiers() {
  if ($('#f-calculation').value === 'original_discount') return false;
  const m = $('#f-method') ? $('#f-method').value : '';
  // ★★★ 2026-10-14 修：判据从「报价方式 = 动态折扣」改成
  //   「按每张固定加价 OR 报价方式要分档 OR 表里已经有行」。
  //
  //   为什么必须改：后端是 `if rule.tiers and original_total:` ——
  //   只要【有分档表】就用分档算，跟 method 是什么无关。
  //   而 V5 那两条（万达报价/良票报价）method=加法、却带 6 档分档表。
  //   ⇒ 旧判据下界面认为"不用分档"，于是：
  //        ① 分档表被藏起来（用户看不到那 6 档）
  //        ② 报价金额/单张限价行反而显示出来
  //        ③ 预览说"报给买家 预估成本 + 0 元"—— 而实际是 +1 元/张
  //      等于界面在骗人（店主截图里那句"预估成本 + 0 元"就是它）。
  if (m === '动态折扣' || m === '动态折扣加法') return true;
  // basis=fixed_per_ticket / cost_plus_fixed 本来就必须配分档表
  const b = $('#f-basis') ? $('#f-basis').value : '';
  if (b === 'fixed_per_ticket' || b === 'cost_plus_fixed') return true;
  // 表里已经有行 → 这条规则就是带分档的，不能把表藏了
  return readTiers().length > 0;
}

function syncMethodRows() {
  const discount = $('#f-calculation').value === 'original_discount';
  $('#f-discount-row').hidden = !discount;
  $('#f-floor-row').hidden = !discount;
  ['f-method', 'f-quote-mode', 'f-capped', 'f-adjust', 'f-limit'].forEach(id => {
    $('#' + id).closest('.rf-item').hidden = discount;
  });
  const needsTiers = methodNeedsTiers();
  if ($('#f-markup-row')) $('#f-markup-row').hidden = needsTiers || discount;
  if ($('#f-tier-block')) $('#f-tier-block').hidden = !needsTiers;
}

function isFixedBasis() {
  const b = $('#f-basis') ? $('#f-basis').value : 'estimated';
  return b === 'fixed_per_ticket' || b === 'cost_plus_fixed';
}

function renderTiers() {
  const box = $('#f-tiers');
  if (!box) return;
  const fixed = isFixedBasis();
  if ($('#f-tier-title')) $('#f-tier-title').textContent = fixed ? '分档固定加减' : ($('#f-basis').value === 'original' ? '动态折扣（按原价比例加减）' : '动态折扣（按成本比例加减）');
  if ($('#f-tier-col3')) $('#f-tier-col3').textContent = fixed ? '每张加减（分）' : '加减比例';
  box.innerHTML = TIERS.map((row, i) => {
    const lo = (row.lower_bps ?? 0) / 100;
    const hi = (row.upper_bps ?? 10000) / 100;
    const adj = row.adjustment_bps ?? 0;
    const add = row.fixed_add_fen ?? 0;
    const amount = fixed ? add : adj;
    const signKey = fixed ? '_fixedSign' : '_ratioSign';
    const sign = Math.sign(amount) || row[signKey] || 1;
    return `<tr>
      <td><input type="number" class="tier-num" data-i="${i}" data-k="lower_bps"
                 step="0.01" value="${lo}" aria-label="第${i + 1}档折扣率下限"></td>
      <td><input type="number" class="tier-num" data-i="${i}" data-k="upper_bps"
                 step="0.01" value="${hi}" aria-label="第${i + 1}档折扣率上限"><label><input type="checkbox" class="tier-inclusive" data-i="${i}" ${row.upper_inclusive ? 'checked' : ''}>包含上限</label></td>
      <td>${fixed
        ? `<input type="number" class="tier-num" data-i="${i}" data-k="fixed_add_fen"
                   step="1" min="0" value="${Math.abs(add)}" aria-label="第${i + 1}档金额（分）"><span class="tier-unit">分</span>`
        : `<input type="number" class="tier-num" data-i="${i}" data-k="adjustment_bps"
                   step="0.1" min="0" value="${Math.abs(adj) / 100}" aria-label="第${i + 1}档比例（%）"><span class="tier-unit">%</span>`}</td>
      <td><div class="tier-sign">
             <button type="button" class="tier-sign-btn ${sign > 0 ? 'on' : ''}"
                     data-i="${i}" data-sign="1" title="加价" aria-label="第${i + 1}档加价" aria-pressed="${sign > 0}">+</button>
             <button type="button" class="tier-sign-btn ${sign < 0 ? 'on' : ''}"
                     data-i="${i}" data-sign="-1" title="减价" aria-label="第${i + 1}档减价" aria-pressed="${sign < 0}">−</button>
           </div></td>
      <td><button type="button" class="tier-del" data-del="${i}"
                  title="删掉这一档">✕</button></td>
    </tr>`;
  }).join('');

  // 输入即写回 TIERS（不等到保存）
  // ★ 必须用 $$（querySelectorAll）—— `$` 是 querySelector，返回单个或 null，
  //   对它调 .forEach 直接 TypeError。我第一版三个都写成了 `$`，
  //   结果 openModal 在 renderTiers 抛异常 → 弹窗根本打不开（第 210 行没执行到）。
  $$('.tier-num', box).forEach(inp => {
    inp.oninput = () => {
      const i = Number(inp.dataset.i);
      const k = inp.dataset.k;
      let v = Number(inp.value || 0);
      if (k !== 'fixed_add_fen') v = Math.round(v * 100);   // % → bps
      if (k === 'adjustment_bps' || k === 'fixed_add_fen') {
        const signKey = k === 'fixed_add_fen' ? '_fixedSign' : '_ratioSign';
        const sign = v < 0 ? -1 : Math.sign(TIERS[i][k]) || TIERS[i][signKey] || 1;
        TIERS[i][signKey] = sign;
        if (Number(inp.value) < 0) inp.value = String(Math.abs(Number(inp.value)));
        $$('.tier-sign-btn', inp.closest('tr')).forEach(button => {
          const selected = Number(button.dataset.sign) === sign;
          button.classList.toggle('on', selected);
          button.setAttribute('aria-pressed', String(selected));
        });
        v = Math.round(Math.abs(v)) * sign;
      }
      TIERS[i][k] = v;
      updatePreview();
    };
  });
  $$('.tier-inclusive', box).forEach(input=>{input.onchange=()=>{TIERS[Number(input.dataset.i)].upper_inclusive=input.checked;updatePreview();};});
  $$('.tier-sign-btn', box).forEach(btn => {
    btn.onclick = () => {
      const i = Number(btn.dataset.i);
      const sign = Number(btn.dataset.sign);
      const key = isFixedBasis() ? 'fixed_add_fen' : 'adjustment_bps';
      TIERS[i][isFixedBasis() ? '_fixedSign' : '_ratioSign'] = sign;
      TIERS[i][key] = Math.abs(TIERS[i][key] || 0) * sign;
      renderTiers();
      updatePreview();
    };
  });
  $$('.tier-del', box).forEach(btn => {
    btn.onclick = () => {
      TIERS.splice(Number(btn.dataset.del), 1);
      renderTiers();
      updatePreview();
    };
  });

  if ($('#f-tier-help')) {
    // ★ 说明里必须写出折扣率怎么算 —— 票达人那张表只有四列，
    //   没有"折扣率按"下拉，算法是固定的，所以要把口径写出来给人看。
    const basis = $('#f-basis') ? $('#f-basis').value : 'estimated';
    const how = pricingTierDescription({basis});
    $('#f-tier-help').textContent = TIERS.length
      ? `${METHOD_NOTICE ? METHOD_NOTICE + ' ' : ''}共 ${TIERS.length} 档 · ${how} · ${fixed ? '100分＝1元 · ' : ''}＋加价 / −减价；${$('#f-allow-rounding-loss').checked ? '允许取整后低于成本' : '取整后低于成本时回退到成本价'}`
      : '没有分档 → 按「报价金额」算（成本 + N 元）';
  }
}

function readTiers() {
  // 读回时把 % 形式转成 bps（渲染时已转，这里只做一次兜底修正）
  return TIERS.map(r => ({
    lower_bps: Number(r.lower_bps || 0),
    upper_bps: Number(r.upper_bps || 0),
    adjustment_bps: Number(r.adjustment_bps || 0),
    fixed_add_fen: Number(r.fixed_add_fen || 0),
    upper_inclusive: !!r.upper_inclusive,
  }));
}

function addTier() {
  const last = TIERS[TIERS.length - 1];
  // At a complete 0–100% table, split the final interval and retain its
  // existing adjustment. Adding a draft row must not silently change prices.
  if (last && Number(last.upper_bps) >= 10000 && Number(last.upper_bps) - Number(last.lower_bps) >= 2) {
    const midpoint = Math.floor((Number(last.lower_bps) + Number(last.upper_bps)) / 2);
    TIERS.push({ ...last, lower_bps: midpoint });
    last.upper_bps = midpoint;
    last.upper_inclusive = false;
    renderTiers(); updatePreview();
    return;
  }
  const lo = last ? Number(last.upper_bps || 0) : 0;
  if (lo >= 100000) { $('#m-status').textContent = '折扣率已到1000%上限，请先调整现有区间。'; return; }
  const hi = Math.min(100000, lo + 500);
  if (last) last.upper_inclusive = false;
  const fixed = isFixedBasis();
  TIERS.push(fixed
    ? { lower_bps: lo, upper_bps: hi, adjustment_bps: 0,
        fixed_add_fen: 100, upper_inclusive: hi >= 10000 }
    : { lower_bps: lo, upper_bps: hi, adjustment_bps: 100,
        fixed_add_fen: 0, upper_inclusive: hi >= 10000 });
  renderTiers();
  updatePreview();
}

function updatePreview() {
  const r = collectForm();
  const mode = DATA.options.price_mode_of_quote[r.quote_mode] || '?';
  const parts = [];
  const problems = [];
  const tierDiagnostics=pricingTierDiagnostics(r);
  if(r.original_discount_bps==null)problems.push(...tierDiagnostics.errors);

  // 校验（与后端 validate_rule 同口径）
  if (!r.name) problems.push('规则名称不能为空');
  // ★★ 2026-10-14：有 channel 的规则【按渠道】匹配，不靠院线。
  //   不排除的话，V5 那两条（万达报价/良票报价）会被这条判为
  //   "匹配不上任何影院" —— 保存被拦下，而它们其实是好的。
  //   根因：校验只认 brands 一个维度，不认识 channel。
  if (!r.brands.length && !r.channel) {
    problems.push('未选择包含院线 —— 这条规则匹配不上任何影院'
      + '（若是按渠道生效的规则，请设置渠道）');
  }
  if (r.price_left_yuan >= r.price_right_yuan)
    problems.push(`猫淘价区间 [${r.price_left_yuan}, ${r.price_right_yuan}) 为空`);

  // ★★ 预览必须说【真正生效的那条路】。
  //   踩过：选「动态折扣」时分档表已经决定价格了，
  //   预览却还在说"报给买家 预估成本 + 2 元"（读的是报价金额）——
  //   而后端是分档优先，报价金额根本不参与。等于预览在骗人。
  const usesTiers = methodNeedsTiers();
  if (r.original_discount_bps != null) {
    if (!(r.original_discount_bps > 0 && r.original_discount_bps <= 10000)) problems.push('原价折扣必须大于0且不超过10折');
    parts.push(`按官方原价 × ${r.original_discount_bps / 1000}折计算，一口价，不叠加分档；最低${r.minimum_price_fen / 100}元/张且不低于成本`);
  } else if (usesTiers) {
    if (r.tiers && r.tiers.length) {
      // ★★ 2026-10-14：按 basis 说【真话】。
      //   原来不管什么 basis 都写"落档后按比例加减" ——
      //   而 basis=fixed_per_ticket（万达那条）是【每张固定加钱】，
      //   跟比例无关。预览说错口径，运营就会按错的算法估算毛利。
      const b = r.basis || 'estimated';
      const how = b === 'fixed_per_ticket'
        ? '落档后按该档的<b>每张固定加价</b>（不看比例）'
        : b === 'cost_plus_fixed'
          ? '落档后按该档的<b>整单固定加价</b>（不看比例）'
          : b === 'original'
            ? '落档后<b>按比例加减（基数 = 官方原价）</b>'
            : '落档后<b>按比例加减（基数 = 预估成本）</b>';
      const rate = pricingTierDescription(r);
      parts.push(`命中后：报给买家由 <span class="hl">分档表算</span>`
        + `（${rate}；${how}）`);
    } else {
      problems.push('选了「动态折扣」但分档表是空的 —— '
        + '后端会退回「成本 + 报价金额」，不是动态折扣');
      parts.push(`<span class="hl">★ 分档表为空</span>：实际按「成本 + 报价金额」算`);
    }
  } else {
    parts.push(`命中后：报给买家 <span class="hl">预估成本 + ${r.markup_yuan} 元</span>`);
  }

  // ★ 店主定的：priceMode / maxPrice 是良票接口的字段名（不能改），
  //   所以每次出现都跟中文注释。
  parts.push(`报价模式：<span class="hl">${mode === 'FIXED' ? '一口价：报价即成交价' : '限价：报价是上限'}</span>`);
  if (r.capped) {
    parts.push(`maxPrice（总限价）= (预估成本 + ${r.limit_yuan} 元) × 座位数`);
    if (usesTiers && r.tiers && r.tiers.length) {
      // ★★ 动态折扣下「限价 ≥ 报价」这个约束【前端算不出来】——
      //   分档价要官方原价才能算（折扣率 = 成本 ÷ 原价），
      //   而官方原价是询价时才拿到的。所以这里只能提醒，不能断言。
      //   ★ 后端算的时候会判，并留下 "单张限价低于报价" 的说明。
      parts.push(`<span class="dim">★ 请确认限价 ≥ 分档表算出的价`
        + `（后端询价时会判，不满足会被 300005 拒）</span>`);
    }
  } else {
    parts.push(`<span class="dim">不启用限价，不传 maxPrice</span>`);
  }
  if (r.adjust !== '不调整') {
    parts.push(`最后再做「${esc(r.adjust)}」`);
    if (r.adjust === '四舍五入到元-0.1') {
      parts.push(r.allow_rounding_below_cost
        ? '先四舍五入到整元，再减0.1元；允许取整后低于成本，例如44.01元报43.9元'
        : '先四舍五入到整元，再减0.1元；若结果低于成本，仍按成本报价，因此不一定以“.9”结尾');
    }
  }
  parts.push(`座位类型：${esc(DATA.options.seat_type_labels?.[r.seat_type] || '不限座位类型')}`);
  if (r.seat_type !== 'ANY' && r.channel !== 'WANDA') problems.push('会员和非会员座位条件需选择万达路线');
  parts.push(`<span class="dim">院线 ${r.brands.length ? r.brands.length + ' 条' : '不限'} · `
    + `权重 ${r.weight} · ${r.time_start}-${r.time_end}</span>`);

  const box = $('#rule-preview');
  if(r.original_discount_bps==null&&r.tiers?.length)parts.push(...tierDiagnostics.warnings.map(w=>`<span class="bad">⚠ ${esc(w)}</span>`));
  box.innerHTML = parts.join('　·　') +
    (problems.length
      ? '<div class="legacy-preview-line">' +
        problems.map(p => `<span class="bad">✗ ${esc(p)}</span>`).join('<br>') + '</div>'
      : (tierDiagnostics.warnings.length?'<div class="dim legacy-preview-line">请核对以上分档提示；未匹配分档可能导致报价被拦截</div>':'<div class="dim legacy-preview-line">✓ 没有发现问题</div>'));
}


 // Keep the tested form controls and calculation units; give the new console its own layout.
 const grid=$('.rf-grid'),placed=new Set();grid.classList.add('studio-rule-layout');
 const fridayField=node('div','rf-item');
 const fridayLabel=node('label','rf-label','启用周五会员专享优惠');
 const fridayInput=node('input');
 fridayInput.type='checkbox';
 fridayInput.id='f-friday-member-offer';
 const fridayHelp=node('span','dim','适用的周五场次优先用万达核实的优惠价。关闭或优惠不可用时按会员价报价。');
 fridayHelp.id='f-friday-member-offer-help';
 fridayInput.setAttribute('aria-describedby',fridayHelp.id);
 fridayField.append(fridayLabel,fridayInput,fridayHelp);
 grid.append(fridayField);
 for(const [title,ids,collapsed] of [
  ['基本信息',['f-name','f-weight','f-channel','f-enabled','f-friday-member-offer'],false],
  ['售价与采购限价',['f-calculation','f-method','f-discount-row','f-floor-row','f-markup-row','f-limit','f-tier-block','f-quote-mode','f-capped','f-adjust'],false],
  ['适用范围',['f-brands','f-excluded','f-time-start','f-price-left','f-halls','f-excluded-halls','f-seat-type','f-fixed-cost'],true]
 ]){
  const section=document.createElement(collapsed?'details':'section');section.className='studio-rule-section';
  const heading=document.createElement(collapsed?'summary':'h4');heading.textContent=title;section.append(heading);
  const body=document.createElement('div');body.className='studio-section-fields';section.append(body);
  for(const id of ids){const target=$('#'+id),field=target?.closest('.rf-item');if(field&&!placed.has(field)){placed.add(field);body.append(field);}}
  grid.append(section);
 }
 const search=document.createElement('input');search.type='search';search.placeholder='搜索院线';search.className='studio-brand-search';search.setAttribute('aria-label','搜索院线');$('#f-brands').before(search);
 search.addEventListener('input',()=>{const keyword=search.value.trim().toLowerCase();for(const chip of $$('#f-brands .chip'))chip.hidden=!chip.dataset.brand.toLowerCase().includes(keyword);});
 $('.tip-required').title='采购预估价经过本店规则计算为对客售价。采购限价用于后续采购控制，和买家支付金额分别保存。';
 const renderOriginalPreview=updatePreview;
 updatePreview=()=>{renderOriginalPreview();const box=$('#rule-preview');box.innerHTML=box.innerHTML.replace('一口价：报价即成交价','一口价：确定采购报价').replace('限价：报价是上限','预估采购价：对客售价按本店规则计算').replace('整单固定加价','每张固定加价 × 张数');};
 const cancel=()=>{if(BUSY)return;const changed=initial&&JSON.stringify(collectForm())!==JSON.stringify(initial);if(changed&&!window.confirm('放弃这次未完成的编辑？'))return;onCancel();dialog.close();};
 dialog.addEventListener('cancel',event=>{event.preventDefault();cancel();});
 const dirty=()=>{if(dialog.open)onDirty(JSON.stringify(collectForm())!==JSON.stringify(initial));};
 root.addEventListener('input',dirty);root.addEventListener('change',dirty);root.addEventListener('click',dirty);
 return {dialog,host,setBusy(value){BUSY=value;host.inert=value;},async open(rule,config){
  await ready;search.value='';
  original=clone(rule);RULES=[clone(rule)];EDIT_INDEX=0;
  const options={methods:['加法','动态折扣'],quote_modes:['渠道预估价','渠道一口价','万达专用报价'],adjusts:['不调整','四舍五入到元-0.1','四舍五入到元','四舍五入到角'],seat_types:['ANY','MEMBER','NON_MEMBER'],bases:Object.keys(BASES),basis_labels:BASES,price_mode_of_quote:{'渠道预估价':'LIMIT','渠道一口价':'FIXED','万达专用报价':'FIXED'},...clone(config.options||{})};
  for(const [key,field] of [['methods','method'],['quote_modes','quote_mode'],['adjusts','adjust'],['seat_types','seat_type'],['bases','basis']])options[key]=[...new Set([...(options[key]||[]),rule[field]].filter(v=>v!=null))];
  options.quote_mode_disabled=[...new Set(['场景预估价',...(options.quote_mode_disabled||[]),...(options.quote_modes_disabled||[])])];
  DATA={options,brands:config.brands||config.known_brands||[]};openModal(0);
  $('.tier-basis-row').hidden=false;
  $('#m-close').onclick=cancel;$('#m-cancel').onclick=cancel;$('#m-save').textContent='完成编辑';
  $('#m-title').textContent='编辑规则 · '+rule.name;
  for(const label of $$('.rf-item>.rf-label')){const input=label.parentElement.querySelector('input[id],select[id],button[role=switch]');if(input)label.htmlFor=input.id;}
  initial=clone(collectForm());onDirty(false);dialog.showModal();$('#f-name').focus();
 }};
}
