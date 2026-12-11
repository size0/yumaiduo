/* Platform strings are rendered as text; no platform HTML is trusted. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const base=(window.__DSH_BASE__||'/').replace(/\/$/,'');
  const state={shops:[],shop:null,tab:'products',page:1,metricPage:1,total:0,metricTotal:0,epoch:0,csv:[]};
  const statuses={'0':'在售','1':'已售','-1':'已删除','-2':'已下架','-9':'草稿'};
  const channels={middleware:'中台',web_personal:'个人 web',web_shop:'鱼小铺 web'};
  const taskStates={QUEUED:'待执行',RUNNING:'执行中',SUCCEEDED:'成功',FAILED:'失败',UNKNOWN:'结果待核实',AWAITING_CONFIRMATION:'等待平台确认',PAUSED:'已暂停',QUARANTINED:'已隔离·待核实',SKIPPED:'已跳过'};
  const actions={polish:'商品擦亮',polish_all:'平台全店擦亮',polish_batch:'逐件擦亮在售商品',up_shelf:'上架',off_shelf:'下架',edit:'修改价格/库存',edit_web:'编辑商品',publish_physical:'发布商品（网页版）',publish_virtual:'发布电影票',publish_submission:'发布商品（提交阶段）'};
  const selected=new Set(),productNames=new Map();
  let actionDraft=null;
  function selection(){ $('ops-selection').textContent=`已选 ${selected.size} 件`; }
  async function readResponse(response){
    const raw=await response.text();
    try{return raw?JSON.parse(raw):{};}catch(_){
      throw Error(`接口返回了非 JSON 内容（HTTP ${response.status}），请刷新页面后重试`);
    }
  }
  async function write(body,shop=state.shop){
    if(!shop)throw Error('请先选择店铺');
    const response=await fetch(base+'/api/operations',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({...body,platform:shop.platform||"xianyu",tenant_id:shop.tenant_id,shop_id:shop.shop_id})});
    const result=await readResponse(response);
    if(!response.ok||!result.ok)throw Error(result.error||'任务提交失败');
    return result;
  }
  const messages={OPERATIONS_EXECUTION_DISABLED:'当前操作尚未启用，请求未提交，商品状态未改变。',E_FORBIDDEN:'鱼麦多拒绝了此接口访问。请在「已订阅服务 → 重新授权」核对商品读取、商品修改、商品发布及经营数据读取权限，再点击刷新；若已授权仍被拒绝，请核查平台权限状态。',
    E_PLUGIN_SCOPE_DENIED:'当前插件缺少该接口权限，请在鱼麦多「已订阅服务 → 重新授权」补充授权后重试。',
    E_PLUGIN_DEVELOPER_APP_GATEWAY_REQUIRED:'全店擦亮被平台权限门禁拦截。请到鱼麦多开发者中心「设置」核对 App 网关能力认证及开发者有效状态，通过后再执行。',
    E_OAUTH_FLOW_FAILED:'平台业务校验未通过，请查看鱼麦多失败日志；该错误码未说明具体拒绝原因。',
    FAIL_BIZ_PC_NOT_SUPPORT_PUBLISH_OR_EDIT:'闲鱼明确拒绝本次网页发布：该商品暂不支持网页发布，请到闲鱼 App 发布。不会自动换通道或重发。',
    POLISH_UPSTREAM_TIMEOUT:'擦亮请求已发出，但闲鱼上游未响应，结果待核实。不会自动重试；其他商品可继续执行。',
    UPSTREAM_RESULT_UNKNOWN:'旧请求没有保存详细错误，结果仍待核实，不会自动重试。',
    MOVIE_TICKET_CATEGORY_REQUIRED:'分类不是实时字典中的电影票，请刷新页面重新选择电影票分类。',
    PLUGIN_SECRET_MISSING:'插件尚未连接平台。',OPERATIONS_READ_UNAVAILABLE:'平台查询暂不可用，请稍后重试。'};
  function text(tag,value,cls){const el=document.createElement(tag);el.textContent=value??'—';if(cls)el.className=cls;return el;}
  function error(e){$('ops-error').textContent=messages[e.message]||e.message||'查询失败';$('ops-error').hidden=false;}
  function money(v){return v===null||v===undefined?'—':Number.isFinite(Number(v))?'¥'+(Number(v)/100).toFixed(2):'—';}
  function time(v){if(!v)return '未同步';const d=new Date(v);return Number.isNaN(d.getTime())?'未知时间':d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});}
  function range(v){return Array.isArray(v)&&v.length===2?v.join(' 至 '):'统计日期未提供';}
  function taskResult(task,hasUnresolved){
    const result=task.result||{};
    const detail=result.reason||result.error||'';
    const explanation=typeof result.message==='string'?result.message:(messages[detail]||detail);
    if(task.status==='QUEUED'){const creation=task.action==='publish_virtual'||(task.action==='publish_physical'&&task.payload?.publishChannel==='web_personal');const independentPolish=task.action==='polish'&&/^[0-9]{1,24}$/.test(task.payload?.item_id||'')&&hasUnresolved.every(p=>p.action==='polish'&&/^[0-9]{1,24}$/.test(p.payload?.item_id||'')&&p.payload.item_id!==task.payload.item_id);const blocked=hasUnresolved.some(prior=>prior.status!=='UNKNOWN'||!['polish','polish_all'].includes(prior.action))||(!creation&&!independentPolish&&hasUnresolved.length>0);return blocked?'等待前一条待核实任务':'等待执行';}
    if(task.status==='QUARANTINED')return (detail?(messages[detail]||detail)+'；':'')+'请求已结束，结果保留待核实；不重试、不再阻塞新任务。';
    if(task.status==='SKIPPED'&&detail==='POLISH_SCHEDULE_EXPIRED')return '历史每日擦亮已过期，不补跑；后续按当天计划执行。';
    if(task.status==='UNKNOWN'&&task.queue_blocking===false)return '历史擦亮结果保留待核实；不阻塞新任务，也不自动重试。';
    if(task.status==='UNKNOWN')return detail?`平台结果待核实：${explanation}`:'平台结果待核实（不会自动重试）';
    if(task.status==='SUCCEEDED')return detail||'执行成功';
    if(task.status==='FAILED')return explanation||'执行失败';
    return detail||'—';
  }
  async function api(operation,query={}) {
    if(!state.shop)throw Error('请先选择店铺');
    const epoch=state.epoch;
    const params=new URLSearchParams({platform:state.shop.platform||"xianyu",tenant_id:state.shop.tenant_id,shop_id:state.shop.shop_id,operation,...query});
    const r=await fetch(base+'/api/operations?'+params,{headers:{accept:'application/json'}});
    const data=await readResponse(r);
    if(epoch!==state.epoch)throw Error('STALE_VIEW');
    if(!r.ok||data.ok===false)throw Error(data.error||'平台查询失败');
    return data;
  }
  async function run(fn){$('ops-error').hidden=true;try{await fn();}catch(e){if(e.message!=='STALE_VIEW')error(e);}}
  function empty(tbody,cols,message){const tr=document.createElement('tr');const td=text('td',message,'ops-empty');td.colSpan=cols;tr.append(td);tbody.replaceChildren(tr);}
  function table(headers,rows){const table=document.createElement('table'),head=document.createElement('thead'),body=document.createElement('tbody'),tr=document.createElement('tr');
    headers.forEach(h=>tr.append(text('th',h)));head.append(tr);rows.forEach(row=>{const r=document.createElement('tr');row.forEach(c=>r.append(text('td',c)));body.append(r);});
    if(!rows.length)empty(body,headers.length,'该统计窗口暂无数据');
    table.append(head,body);return table;
  }
  const compass=window.createOperationsCompass({api,state,text,time,range});
  async function products(){
    selected.clear();selection();$('ops-select-all').checked=false;
    const body=$('ops-product-rows');empty(body,7,'正在读取商品…');
    const query={page:state.page,pageSize:20,keyword:$('ops-keyword').value};
    if($('ops-status').value!=='')query.itemStatus=$('ops-status').value;
    let data;
    try{data=await api('products',query);}
    catch(e){
      if(e.message!=='STALE_VIEW'){
        empty(body,7,'商品读取失败，请查看上方提示后重试。');
        $('ops-product-count').textContent='未获取商品数量';
        $('ops-prev').disabled=true;$('ops-next').disabled=true;
      }
      throw e;
    }
    state.total=data.total||0;body.replaceChildren();productNames.clear();
    for(const item of data.items||[]){
      productNames.set(item.itemId,item.title||'未命名商品');
      const row=document.createElement('tr'),cell=document.createElement('td'),wrap=document.createElement('div');wrap.className='ops-item';
      const choose=document.createElement('td'),check=document.createElement('input');
      check.type='checkbox';check.dataset.itemId=item.itemId;check.setAttribute('aria-label','选择 '+(item.title||item.itemId));
      check.onchange=()=>{check.checked?selected.add(item.itemId):selected.delete(item.itemId);selection();};
      choose.append(check);row.append(choose);
      wrap.append(compass.image(item));
      const label=text('div',item.title||'未命名商品');label.append(text('small',item.itemId));wrap.append(label);cell.append(wrap);row.append(cell);
      [money(item.reservePrice),item.quantity??'—',statuses[item.itemStatus]||'未知'].forEach(v=>row.append(text('td',v)));
      row.append(compass.cell(item));
      const action=document.createElement('td'),button=text('button','查看详情');button.onclick=()=>run(()=>detail(item.itemId));action.append(button);row.append(action);body.append(row);
    }
    if(!data.items?.length)empty(body,7,'没有符合条件的商品');
    $('ops-product-count').textContent=`共 ${state.total} 件`;$('ops-page').textContent=`第 ${state.page} 页`;
    $('ops-prev').disabled=state.page<=1;$('ops-next').disabled=state.page*20>=state.total;
  }
  async function detail(itemId){
    const [item,skus]=await Promise.all([api('product',{item_id:itemId}),api('skus',{item_id:itemId})]);
    $('ops-detail-title').textContent=item.title||item.itemId;
    const body=$('ops-detail-body');body.replaceChildren(
      text('p',`${money(item.reservePrice)} · 库存 ${item.quantity??'未知'} · ${channels[item.publishChannel]||'通道未知'}`),
      text('pre',item.desc||'平台暂未同步商品描述'));
    body.append(table(['规格','价格','库存'],(skus.skus||[]).map(s=>[
      (s.properties||[]).map(p=>`${p.propertyText}：${p.valueText}`).join(' / '),money(s.price),s.quantity])));
    if(!skus.skus?.length)body.append(text('p','此商品暂无多 SKU 记录。'));
    if(['web_shop','web_personal'].includes(item.publishChannel)){
      const button=text('button','完整编辑商品');
      button.onclick=()=>run(async()=>{
        $('ops-detail').close();await switchTab('publishing');await publishing.edit(itemId);
      });
      body.append(button);
    }
    $('ops-detail').showModal();
  }
  async function analytics(){
    state.csv=[];$('ops-kpis').replaceChildren();$('ops-report-table').replaceChildren();
    $('ops-report-time').textContent='正在读取统计…';
    const report=$('ops-report').value;
    const productReport=['product_metrics','product_ranking'].includes(report);
    const query={dateType:$('ops-period').value,page:state.metricPage,pageSize:20};
    if(report==='product_ranking')Object.assign(query,{
      keyword:$('ops-report-keyword').value,sort:$('ops-ranking-sort').value,direction:$('ops-ranking-direction').value,
      min_exposure:$('ops-min-exposure').value,max_conversion:$('ops-max-conversion').value,min_days:$('ops-min-days').value});
    let data;try{data=await api(report,query);}catch(e){if(e.message!=='STALE_VIEW')$('ops-report-time').textContent='统计读取失败，请重试或切换报表';throw e;}
    $('ops-report-time').textContent=productReport?`最近同步：${time(data.syncedAt)}；每件商品的统计日期见表格。`+
      (report==='product_ranking'?` 已读取 ${data.sourceTotal} 件完整快照，筛选后 ${data.total} 件。`:''):
      `实际统计：${range(data.realDateRange)} ｜ 最近同步：${time(data.syncedAt)}`;
    $('ops-metric-pages').hidden=!productReport;
    if(productReport){
      $('ops-kpis').append(text('p',`当前店铺有 ${data.total??0} 件商品统计；表格保留平台实际返回值，缺失项不计为零。`,'workspace-message'));
      const headers=['商品','商品ID','曝光量','曝光人数','浏览量','访客数','咨询人数','支付订单','支付金额（元）','支付转化率','在架天数','统计日期'];
      const rows=(data.items||[]).map(r=>[r.title||r.itemId,r.itemId,r.showPv??'未提供',r.showUv,r.ipv,r.ipvUv,r.chatUv,r.payOrdCnt,r.payAmt,r.ipvPayUcvr,r.daysOnShelf??'未提供',range(r.realDateRange)]);
      $('ops-report-table').append(table(headers,rows));state.csv=[headers,...rows];state.metricTotal=data.total||0;
      $('ops-metric-page').textContent=`第 ${state.metricPage} 页 / 共 ${state.metricTotal} 件`;
      $('ops-metric-prev').disabled=state.metricPage<=1;$('ops-metric-next').disabled=state.metricPage*20>=state.metricTotal;
    }else{
      for(const kpi of data.kpis||[]){
        const card=document.createElement('div');card.className='ops-kpi';card.append(text('span',kpi.label),text('strong',kpi.valueFormat||'—'),
          text('small',`${kpi.cycle||'上一周期'}：${kpi.lastValueFormat||'—'}`));$('ops-kpis').append(card);
      }
      if(!(data.kpis||[]).length){const note=text('p',report==='overview'?'平台店铺总览未返回指标；商品表现、粉丝汇总和客服表现可分别查询。':'该统计窗口暂未提供指标。','workspace-message');if(report==='overview'){const button=text('button','查看商品表现');button.onclick=()=>{$('ops-report').value='product_metrics';$('ops-ranking-controls').hidden=true;state.metricPage=1;run(analytics);};note.append(button);}$('ops-kpis').append(note);}
      const kpis=data.kpis||[],headers=['日期',...kpis.map(k=>k.label)];
      const rows=(data.trend||[]).map(r=>[r.ds,...kpis.map(k=>r[k.code]??'—')]);
      $('ops-report-table').append(table(headers,rows));state.csv=[headers,...rows];
    }
  }
  async function submissionFailures(shop){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
    try{
      const response=await fetch('/movie-ticket-publisher/api/jobs',{headers:{accept:'application/json','x-yumaiduo-shop-id':shop.shop_id},signal:controller.signal});
      const data=await readResponse(response);
      if(!response.ok||data.error||!Array.isArray(data.items))throw Error('发布提交记录暂不可用');
      return data.items.filter(job=>job.tenant_id===shop.tenant_id&&job.shop_id===shop.shop_id&&job.status==='FAILED').flatMap(job=>{
        let result;try{result=JSON.parse(job.response_json||'null');}catch{return [];}
        if(result?.task?.id||result?.result?.task?.id)return [];
        return [{id:'publisher-'+job.id,action:'publish_submission',status:'FAILED',due_at:job.created_at,updated_at:job.updated_at,queue_blocking:false,result:{reason:job.error_code||'发布提交失败'}}];
      });
    }finally{clearTimeout(timer);}
  }
  async function tasks(){
    const epoch=state.epoch,shop={...state.shop},data=await api('tasks');
    let warning='';
    try{data.items=[...(data.items||[]),...await submissionFailures(shop)].sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at));}
    catch(e){warning='部分发布提交记录暂不可用，请点击刷新记录重试。';}
    if(epoch!==state.epoch)throw Error('STALE_VIEW');
    const body=$('ops-task-rows');body.replaceChildren();
    const hasUnresolved=(data.items||[]).filter(task=>task.queue_blocking!==false&&['UNKNOWN','RUNNING','AWAITING_CONFIRMATION'].includes(task.status));
    for(const task of data.items||[]){
      const row=document.createElement('tr');row.dataset.taskId=task.id;if(task.id===state.focusTaskId)row.style.outline='2px solid var(--accent)';
      const actionCell=text('td',actions[task.action]||task.action,'ops-task-action');
      actionCell.dataset.action=task.action||'';
      const statusCell=text('td',taskStates[task.status]||task.status,`ops-task-status ops-task-status-${String(task.status||'').toLowerCase()}`);
      const resultCell=text('td',taskResult(task,hasUnresolved),'ops-task-result');
      if(task.status==='UNKNOWN')resultCell.title='平台结果待核实，不会自动重试；请核查后补录结果。';
      row.append(actionCell,statusCell,text('td',time(task.due_at)),text('td',time(task.updated_at)),resultCell);
      if(['QUEUED','PAUSED'].includes(task.status)){
        const button=text('button',task.status==='QUEUED'?'暂停':'恢复');
        button.onclick=()=>run(async()=>{
          button.disabled=true;
          try{await write({operation:task.status==='QUEUED'?'pause':'resume',task_id:task.id});await tasks();}
          finally{button.disabled=false;}
        });
        resultCell.append(button);
      }
      if(['RUNNING','UNKNOWN','AWAITING_CONFIRMATION','QUARANTINED'].includes(task.status)){
        const button=text('button','核查结果'),input=document.createElement('input');
        if(task.action.startsWith('publish_')){
          input.placeholder='已发布商品 ID（可选）';input.setAttribute('aria-label','待核查商品 ID');
          resultCell.append(input);
        }
        button.onclick=()=>run(async()=>{
          button.disabled=true;
          try{await write({operation:'recover',task_id:task.id,item_id:input.value.trim()||undefined});await tasks();}
          finally{button.disabled=false;}
        });
        resultCell.append(button);
      }
      body.append(row);
    }
    if(!data.items?.length)empty(body,5,'暂无操作任务');
    if(warning){const row=document.createElement('tr'),cell=text('td',warning,'ops-empty');cell.colSpan=5;row.append(cell);body.append(row);}
  }
  async function polish(){
    $('ops-polish-save').disabled=true;
    $('ops-polish-enabled').checked=false;$('ops-polish-items').value='';
    {
      const data=await api('schedules');
      const config=(data.items||[]).find(row=>row.kind==='polish_schedule'&&row.id==='daily')?.body||
        {enabled:false,time:'09:00',mode:'all',item_ids:[]};
      $('ops-polish-enabled').checked=config.enabled;
      $('ops-polish-time').value=config.time;$('ops-polish-mode').value=config.mode;
      $('ops-polish-items').value=(config.item_ids||[]).join('\n');
      $('ops-polish-items').disabled=config.mode==='all';
      $('ops-polish-result').textContent='';
      $('ops-polish-save').disabled=false;
    }
  }
  $('ops-polish-mode').onchange=()=>{$('ops-polish-items').disabled=$('ops-polish-mode').value==='all';};
  $('ops-polish-form').onsubmit=event=>{
    event.preventDefault();run(async()=>{
      const epoch=state.epoch;$('ops-polish-save').disabled=true;
      try{
        await write({operation:'save_polish_schedule',config:{
          enabled:$('ops-polish-enabled').checked,time:$('ops-polish-time').value,mode:$('ops-polish-mode').value,
          item_ids:$('ops-polish-mode').value==='all'?[]:$('ops-polish-items').value.split(/[\s,，]+/).filter(Boolean)}});
        if(epoch===state.epoch)$('ops-polish-result').textContent='已保存';
      }finally{$('ops-polish-save').disabled=false;}
    });
  };
  async function refresh(){if(!state.shop)return;await ({products,polish,publishing:async()=>{},'auto-publishing':async()=>{await window.operationsAuto?.load();},'creative-settings':async()=>{},analytics,tasks}[state.tab])();}
  $('ops-select-all').onchange=()=>{
    document.querySelectorAll('#ops-product-rows input[type=checkbox]').forEach(check=>{
      check.checked=$('ops-select-all').checked;
      check.checked?selected.add(check.dataset.itemId):selected.delete(check.dataset.itemId);
    });selection();
  };
  document.querySelectorAll('[data-action]').forEach(button=>button.onclick=()=>{
    if(!state.shop)return;
    const action=button.dataset.action;
    if(!['polish_all','polish_batch'].includes(action)&&!selected.size){error(Error('请先选择商品'));return;}
    actionDraft={action,shop:{...state.shop},items:['polish_all','polish_batch'].includes(action)?[null]:[...selected],
      keys:new Map(),submitted:new Set(),payload:null};
    for(const id of actionDraft.items)actionDraft.keys.set(id,crypto.randomUUID());
    $('ops-action-title').textContent='确认'+actions[action];
    $('ops-action-dialog').dataset.action=action;
    $('ops-action-dialog').dataset.state='confirm';
    const list=$('ops-action-items');list.replaceChildren();
    for(const id of actionDraft.items.filter(Boolean)){const li=text('li',productNames.get(id)||'商品');li.append(text('small','商品编号：'+id));list.append(li);}
    list.hidden=!list.children.length;
    $('ops-action-note').textContent=action==='off_shelf'?'下架后买家将无法购买该商品，商品资料会保留。确认后提交下架请求，处理结果可在任务记录查看。':action==='up_shelf'?'确认后提交上架请求，处理结果可在任务记录查看。':'请核对店铺和商品，确认后提交操作。';
    $('ops-action-summary').textContent=`店铺：${state.shop.display_name||state.shop.shop_id}；`+
      (action==='polish_batch'?'读取全部在售商品，逐件调用 H5 擦亮；每件独立记录结果，当日重复提交复用任务。':action==='polish_all'?'调用平台原生全店擦亮，需要 App 网关认证。':`共 ${selected.size} 件商品。`);
    $('ops-edit-fields').hidden=action!=='edit';
    $('ops-edit-price').value=$('ops-edit-stock').value='';
    $('ops-edit-price').disabled=$('ops-edit-stock').disabled=false;
    $('ops-action-result').textContent='';$('ops-action-feedback').hidden=true;$('ops-action-tasks').hidden=true;
    $('ops-action-submit').hidden=false;$('ops-action-submit').disabled=false;$('ops-action-submit').textContent='确认'+actions[action];
    $('ops-action-close').textContent='取消';$('ops-action-dismiss').disabled=false;
    $('ops-action-dialog').showModal();
  });
  $('ops-action-close').onclick=()=>$('ops-action-dialog').close();
  $('ops-action-dismiss').onclick=()=>{if(!$('ops-action-close').disabled)$('ops-action-dialog').close();};
  $('ops-action-tasks').onclick=()=>{const shop=actionDraft?.shop;$('ops-action-dialog').close();if(shop?.shop_id===state.shop?.shop_id&&shop?.tenant_id===state.shop?.tenant_id)run(()=>switchTab('tasks'));};
  function actionFeedback(kind,title,message){$('ops-action-dialog').dataset.state=kind;$('ops-action-feedback').hidden=false;$('ops-action-feedback-title').textContent=title;$('ops-action-result').textContent=message;}
  $('ops-action-dialog').addEventListener('cancel',event=>{
    if($('ops-action-close').disabled)event.preventDefault();
  });
  $('ops-action-form').onsubmit=async event=>{
    event.preventDefault();
    const draft=actionDraft;if(!draft||$('ops-action-submit').disabled)return;
    const submit=$('ops-action-submit');submit.disabled=true;submit.textContent='正在提交…';$('ops-action-close').disabled=true;$('ops-action-dismiss').disabled=true;
    actionFeedback('pending','正在提交','正在提交'+actions[draft.action]+'请求，请稍候。');
    try{
      if(!draft.payload){
        const patch={};
        if(draft.action==='edit'){
          const price=$('ops-edit-price').value,stock=$('ops-edit-stock').value;
          if(price!==''){
            if(!/^\d+(\.\d{1,2})?$/.test(price)||Number(price)<=0)throw Error('售价须大于零，最多两位小数');
            patch.reservePrice=Math.round(Number(price)*100);
          }
          if(stock!==''){
            if(!/^[0-9]{1,24}$/.test(stock)||!Number.isSafeInteger(Number(stock)))throw Error('库存须为非负整数');
            patch.quantity=Number(stock);
          }
          if(!Object.keys(patch).length)throw Error('请填写售价或库存');
        }
        draft.payload=patch;
      }
      // Freeze values after the first submission. Repeating after a lost HTTP
      // response uses the same keys and payload, never creates a second task.
      $('ops-edit-price').disabled=$('ops-edit-stock').disabled=true;
      for(const id of draft.items){
        if(draft.submitted.has(id))continue;
        const submitted=await write({operation:'enqueue',action:draft.action,idempotency_key:draft.keys.get(id),
          payload:{...draft.payload,...(id===null?{}:{item_id:id})}},draft.shop);
        draft.submitted.add(id);if(draft.action==='polish_batch')draft.batchCount=submitted.count;
        actionFeedback('pending','正在提交',`已提交 ${draft.submitted.size}/${draft.items.length} 件。`);
      }
      actionFeedback('submitted','请求已提交',draft.action==='polish_batch'?`已提交 ${draft.batchCount} 件商品擦亮任务。提交不代表执行完成，请查看任务记录。`:`已提交 ${draft.submitted.size} 件商品的${actions[draft.action]}请求。提交不代表执行完成，请查看任务记录。`);
      submit.hidden=true;$('ops-action-tasks').hidden=false;
    }catch(e){
      const blocked=e.message==='OPERATIONS_EXECUTION_DISABLED';
      const prefix=draft.submitted.size?`已提交 ${draft.submitted.size}/${draft.items.length} 件，剩余请求未确认。`:'';
      actionFeedback('error',blocked?'暂时无法'+actions[draft.action]:'提交未完成',prefix+(blocked?`当前${actions[draft.action]}功能尚未启用，本次请求未提交，商品状态未改变。`:(messages[e.message]||e.message))+(blocked?'':' 可重试未确认的请求，已提交的商品不会重复提交。'));
      submit.disabled=blocked;submit.textContent=blocked?'暂不可用':'重试未完成的请求';$('ops-action-tasks').hidden=!draft.submitted.size;
    }finally{$('ops-action-close').disabled=false;$('ops-action-close').textContent='关闭';$('ops-action-dismiss').disabled=false;}
  };
  function announceShop(){window.operationsContext=state.shop?{tenantId:state.shop.tenant_id,shopId:state.shop.shop_id}:null;document.dispatchEvent(new CustomEvent('operations:shop',{detail:window.operationsContext}));}
  async function switchTab(name){
    compass.close();
    state.epoch++;state.tab=name;
    document.querySelectorAll('[data-tab]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.tab===name)));
    for(const tab of ['products','polish','publishing','auto-publishing','creative-settings','analytics','tasks'])$('ops-'+tab).hidden=tab!==state.tab;
    await refresh();
  }
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>run(()=>switchTab(b.dataset.tab)));
  window.operationsNavigation={showTasks:async(shopId,taskId)=>{
    const index=state.shops.findIndex(shop=>String(shop.shop_id)===String(shopId));if(index<0)throw Error('发布店铺不在当前授权列表中');
    state.epoch++;state.shop=state.shops[index];state.page=state.metricPage=1;$('ops-shop').value=String(index);announceShop();$('ops-detail').close();compass.close();compass.invalidate();state.csv=[];state.focusTaskId=taskId||null;await switchTab('tasks');
  }};
  $('ops-shop').onchange=()=>{state.epoch++;state.shop=state.shops[Number($('ops-shop').value)]||null;state.page=state.metricPage=1;announceShop();
    $('ops-detail').close();compass.close();compass.invalidate();state.csv=[];run(refresh);};
  $('ops-search').onsubmit=e=>{e.preventDefault();state.epoch++;state.page=1;compass.invalidate();run(products);};
  $('ops-prev').onclick=()=>{if(state.page>1){state.epoch++;state.page--;run(products);}};
  $('ops-next').onclick=()=>{if(state.page*20<state.total){state.epoch++;state.page++;run(products);}};
  $('ops-report-load').onclick=()=>{state.epoch++;state.metricPage=1;run(analytics);};
  $('ops-report').onchange=()=>{$('ops-ranking-controls').hidden=$('ops-report').value!=='product_ranking';state.epoch++;state.metricPage=1;run(analytics);};
  $('ops-period').onchange=()=>{state.epoch++;state.metricPage=1;run(analytics);};
  $('ops-metric-prev').onclick=()=>{if(state.metricPage>1){state.epoch++;state.metricPage--;run(analytics);}};
  $('ops-metric-next').onclick=()=>{if(state.metricPage*20<state.metricTotal){state.epoch++;state.metricPage++;run(analytics);}};
  $('ops-tasks-load').onclick=()=>run(tasks);
  document.querySelectorAll('[data-goto-tab]').forEach(button=>button.onclick=()=>run(()=>switchTab(button.dataset.gotoTab)));
  $('ops-export').onclick=()=>{
    if(!state.csv.length)return;
    const field=v=>{let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
    const url=URL.createObjectURL(new Blob(['\ufeff'+state.csv.map(r=>r.map(field).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='经营数据-'+state.shop.shop_id+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  run(async()=>{
    const response=await fetch(base+'/api/shops');const data=await response.json();
    if(!response.ok||data.error_code)throw Error(data.error_code||'无法读取店铺');
    await window.consoleContext.ready;
    const scope=window.consoleContext.current;
    if(scope.platform==='taobao'){
      if(!scope.shop_id)throw Error('请先选择淘宝店铺');
      await window.mountTaobaoPublisher(scope);return;
    }
    if(scope.platform!=='xianyu'){
      const card=document.createElement('section');card.className='console-unsupported';
      const title=document.createElement('h2');title.textContent=({taobao:'淘宝',pinduoduo:'拼多多'}[scope.platform])+'商品运营尚未接通';
      const detail=document.createElement('p');detail.textContent='AI 助理、回复文案、关键词和报价规则可在左侧对应页面设置。商品发布、擦亮和经营数据暂不支持此平台。';
      card.append(title,detail);document.querySelector('.ops-main > header').after(card);
      document.querySelectorAll('.ops-tabs,[id^="ops-"]').forEach(el=>{if(!el.closest('header')){el.hidden=true;el.inert=true;}});
      return;
    }
    state.shops=(Array.isArray(data.shops)?data.shops:[]).filter(row=>(row.platform||'xianyu')==='xianyu');
    $('ops-shop').replaceChildren();
    state.shops.forEach((shop,i)=>{const option=text('option',shop.display_name||shop.shop_id);option.value=String(i);$('ops-shop').append(option);});
    if(!state.shops.length){$('ops-shop').append(text('option','暂无授权店铺'));throw Error('暂无授权店铺');}
    state.shop=state.shops.find(row=>window.consoleContext.same(row,scope))||null;
    if(!state.shop)throw Error("请先选择当前平台的已授权店铺");
    $("ops-shop").value=String(state.shops.indexOf(state.shop));announceShop();await refresh();
  });
})();


