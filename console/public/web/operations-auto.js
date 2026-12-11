(()=>{
 const $=id=>document.getElementById(id),names={generic:'通用电影票',movie_specific:'指定影片',wanda_member:'万达会员座'};
 const labels={ENABLED:'等待执行',PAUSED:'已暂停',RUNNING:'执行中',WAITING:'待生成',GENERATING:'生成中',READY:'已生成',PUBLISHING:'提交发布中',PENDING_CONFIRMATION:'已提交，待平台确认',WAITING_CONFIRMATION:'待平台确认',PUBLISHED:'已发布',COMPLETED:'已完成',PARTIAL_FAILED:'部分失败',FAILED:'失败'};
 const errors={CREATIVE_NOT_CONFIGURED:'请先在创作设置中配置生图和文案服务',REAL_PUBLISH_DISABLED:'当前服务尚未启用发布',AUTO_COUNT_MAX_100:'每批商品数量最多 100 个',AUTO_FUTURE_TIME_REQUIRED:'请选择未来的北京时间',AUTO_WINDOW_INVALID:'请选择同一天内正确的开始和结束时间',AUTO_INTERVAL_INVALID:'每篇间隔须为 1～1440 分钟的整数',AUTO_TASK_NOT_FOUND:'当前店铺不存在这个任务',ADMIN_AUTH_REQUIRED:'登录授权已失效，请重新登录后恢复任务',SHOP_NOT_AUTHORIZED:'当前账号无权操作该店铺',DELIVERY_REGION_REQUIRED:'请选择商品所在地',GENERATION_INTERRUPTED_NO_RETRY:'生成时服务中断，未重复调用 AI',PUBLISH_RESULT_UNKNOWN:'发布响应未知，正在核对平台结果',PLATFORM_PUBLISH_FAILED:'平台执行失败，请查看该店铺任务记录'};
 const friendly=code=>errors[code]||code;
 const node=(tag,value,cls)=>{const e=document.createElement(tag);e.textContent=value??'';if(cls)e.className=cls;return e;};
 const time=v=>v?new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
 const context=()=>String(window.operationsContext?.shopId||window.consoleContext?.current?.shop_id||'');
 let rows=[],legacy=[],scope='',version=0,filter='all',creating=false,formEpoch=0,formShop='',requestId='',categories=[],locations=[],settingsReady=false,optionsEpoch=0;
 let loading=null,nextReadAt=0,readFailures=0;
 function pollDelay(tasks,failures=0){
  if(failures)return Math.min(300000,60000*2**Math.min(failures-1,3));
  return tasks.some(t=>t.status==='ENABLED'&&t.runs?.some(run=>['RUNNING','GENERATING','PUBLISHING'].includes(run.status)))?7000:60000;
 }
 async function request(endpoint,options={},shop=context()){
  if(!shop)throw Error('请先选择店铺');
  const response=await fetch('/movie-ticket-publisher/api/'+endpoint,{...options,headers:{'content-type':'application/json','x-yumaiduo-shop-id':shop}});
  const data=await response.json();if(!response.ok||data.ok===false)throw Error(friendly(data.error||'请求失败'));return data;
 }
 async function locationApi(operation,payload){
  if(formShop!==context())throw Error('店铺已切换，请重新打开任务');
  const identity={platform:'xianyu',tenant_id:window.consoleContext.current.tenant_id,shop_id:formShop,operation},base=(window.__DSH_BASE__||'/ta').replace(/\/$/,'')+'/api/operations';
  const r=await fetch(payload?base:base+'?'+new URLSearchParams(identity),payload?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...identity,...payload})}:{}),x=await r.json();if(!r.ok||x.ok===false)throw Error(x.error||'地址读取失败');return x;
 }
 const phase=row=>row.status==='ENABLED'&&['RUNNING','WAITING_CONFIRMATION'].includes(row.runs?.[0]?.status)?row.runs[0].status:row.status;
 function render(){
  const items=rows.flatMap(r=>r.runs?.flatMap(run=>run.items)||[]);
  $('auto-v2-enabled-count').textContent=rows.filter(r=>r.status==='ENABLED').length;
  $('auto-v2-pending-count').textContent=items.filter(i=>['GENERATING','PUBLISHING','PENDING_CONFIRMATION'].includes(i.status)).length;
  $('auto-v2-done-count').textContent=items.filter(i=>i.status==='PUBLISHED').length;
  const list=$('auto-v2-list'),expanded=new Set([...list.querySelectorAll('details[open][data-run]')].map(d=>d.dataset.run));list.replaceChildren();
  const visible=rows.filter(r=>filter==='all'||r.status===(filter==='enabled'?'ENABLED':'PAUSED'));
  for(const row of visible){
   const card=node('div','','auto-v2-card'),body=node('div'),controls=node('div','','auto-v2-controls'),c=row.config;
   body.append(node('h4',c.name),node('p',c.lines.map(l=>(l.movieName||names[l.kind])+' × '+l.count).join('；')+'；共 '+c.count+' 个 · 每个 ¥'+(c.priceFen/100).toFixed(2)),node('p',c.mode==='window'?'每天 '+c.windowStart+'～'+c.windowEnd+'，每篇至少间隔 '+c.intervalMinutes+' 分钟（北京时间） · 下次批次 '+time(row.next_run_at):c.mode==='daily'?'每天 '+c.dailyTime+'（北京时间） · 下次 '+time(row.next_run_at):c.mode==='once'?'指定时间 '+time(c.runAt):'立即执行'));
   if(row.error)body.append(node('p','任务暂停原因：'+friendly(row.error)));
   for(const run of row.runs||[]){const detail=node('details'),summary=node('summary',time(run.created_at)+' · '+(labels[run.status]||run.status));detail.dataset.run=run.id;detail.open=expanded.has(run.id);detail.append(summary);const ul=node('ul');for(const i of run.items){const li=node('li','#'+i.ordinal+' '+names[i.kind]+' · '+(labels[i.status]||i.status)+(i.error?' · '+friendly(i.error):''));if(i.draft_id){const button=node('button','查看主图');button.type='button';button.onclick=async()=>{button.disabled=true;try{const r=await fetch('/movie-ticket-publisher/api/drafts/'+encodeURIComponent(i.draft_id)+'/images/main',{headers:{'x-yumaiduo-shop-id':row.shop_id}});if(!r.ok)throw Error('图片读取失败');const url=URL.createObjectURL(await r.blob()),img=node('img');img.alt='生成的商品主图';img.style='display:block;max-width:100%;max-height:280px';img.src=url;img.onload=img.onerror=()=>URL.revokeObjectURL(url);li.append(img);button.remove();}catch(e){$('auto-v2-message').textContent=e.message;button.disabled=false;}};li.append(button);}ul.append(li);}detail.append(ul);body.append(detail);}
   controls.append(node('span',labels[phase(row)]||phase(row),'auto-v2-badge'));
   if(['ENABLED','PAUSED'].includes(row.status)){const action=row.status==='PAUSED'?'resume':'pause',button=node('button',action==='pause'?'暂停任务':'恢复任务');button.onclick=async()=>{button.disabled=true;try{await request('auto-publish/tasks/'+encodeURIComponent(row.id)+'/'+action,{method:'POST'},scope);await load();}catch(e){$('auto-v2-message').textContent=e.message;button.disabled=false;}};controls.append(button);}
   card.append(body,controls);list.append(card);
  }
  if(!visible.length)list.append(node('p','暂无任务，点击“新建发布任务”即可自动生成并发布。','auto-v2-empty'));
  if(filter==='all'&&legacy.length){const detail=node('details'),ul=node('ul');detail.append(node('summary','原有草稿定时任务（'+legacy.length+'）'));for(const row of legacy){const li=node('li',(row.title||'草稿')+' · '+time(row.run_at)+' · '+(labels[row.status]||row.status));if(row.status==='ENABLED'){const b=node('button','暂停');b.onclick=async()=>{try{await request('schedules/'+encodeURIComponent(row.id)+'/pause',{method:'POST'},scope);await load();}catch(e){$('auto-v2-message').textContent=e.message;}};li.append(b);}ul.append(li);}detail.append(ul);list.append(detail);}
  const timeline=$('auto-v2-timeline');timeline.replaceChildren();for(const row of rows.filter(r=>r.status==='ENABLED').slice(0,8))timeline.append(node('p',row.config.name+' · '+(row.next_run_at?time(row.next_run_at):'当前批次执行中')));
  if(!timeline.childElementCount)timeline.append(node('p','暂无待执行任务'));
 }
 async function load(quiet=false){
  const shop=context();
  if(loading?.shop===shop&&loading.token===version)return loading.promise;
  if(quiet&&scope===shop&&Date.now()<nextReadAt)return;
  const token=++version,current={shop,token,promise:null};scope=shop;if(!quiet)$('auto-v2-message').textContent='正在读取任务…';$('auto-v2-create').disabled=!shop;
  loading=current;
  current.promise=(async()=>{
   try{const [tasks,old]=await Promise.all([request('auto-publish/tasks',{},shop),request('schedules',{},shop)]);if(token!==version||shop!==context())return;rows=tasks.items||[];legacy=old.items||[];readFailures=0;render();$('auto-v2-message').textContent=tasks.liveEnabled?'任务在云端执行；每天定时任务可随时暂停。发布成功以平台回执为准。':'当前服务尚未启用发布，可查看现有任务。';}
   catch(e){if(token===version){readFailures++;$('auto-v2-message').textContent='读取失败：'+e.message;if(!quiet){rows=[];legacy=[];render();}}}
   finally{if(loading===current){loading=null;if(token===version&&shop===context())nextReadAt=Date.now()+pollDelay(rows,readFailures);}}
  })();
  return current.promise;
 }
 function total(){const n=[...$('auto-task-lines').querySelectorAll('[data-count]')].reduce((a,i)=>a+Number(i.value),0);$('auto-total').textContent='本次共 '+n+' 个商品（每批最多 100 个）';return n;}
 function addLine(){
  const row=node('div','','auto-line'),kind=node('select'),count=node('input'),remove=node('button','删除'),movieBox=node('div','','auto-line-movie'),query=node('input'),search=node('button','搜索影片'),movies=node('select');
  kind.dataset.kind='';kind.setAttribute('aria-label','模板类型');for(const [v,t] of Object.entries(names))kind.add(new Option(t,v));count.type='number';count.value='1';count.min='1';count.max='100';count.step='1';count.required=true;count.dataset.count='';count.setAttribute('aria-label','商品数量');count.oninput=total;remove.type=search.type='button';remove.onclick=()=>{row.remove();total();};query.placeholder='输入影片名';movies.dataset.movie='';movies.setAttribute('aria-label','指定影片');movies.add(new Option('请搜索并选择影片',''));movieBox.hidden=true;
  search.onclick=async()=>{const epoch=formEpoch,shop=formShop;search.disabled=true;try{const result=await Promise.all(['HOT','COMING'].map(type=>request('liangpiao/movies?type='+type+'&pageSize=50&keyword='+encodeURIComponent(query.value.trim()),{},shop)));const x={list:[...new Map(result.flatMap(r=>r.list||[]).map(m=>[String(m.movieId),m])).values()]};if(epoch!==formEpoch)return;movies.replaceChildren(new Option('请选择影片',''));for(const m of x.list||[])movies.add(new Option(m.name,String(m.movieId)));if(!x.list?.length)$('auto-v2-form-message').textContent='未找到影片，请更换关键词';}catch(e){if(epoch===formEpoch)$('auto-v2-form-message').textContent=e.message;}finally{search.disabled=false;}};
  query.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();search.click();}};kind.onchange=()=>{movieBox.hidden=kind.value!=='movie_specific';movies.required=!movieBox.hidden;};movieBox.append(query,search,movies);row.append(kind,count,remove,movieBox);$('auto-task-lines').append(row);total();
 }
 function showLocations(items){locations=items;$('auto-location').replaceChildren(new Option('请选择地址',''),...items.map((v,i)=>new Option(v.label,String(i))));if(items.length)$('auto-location').value='0';}
 async function loadCategories(){
  const epoch=formEpoch,option=++optionsEpoch,shop=formShop,channel=$('auto-channel').value;settingsReady=false;$('auto-v2-save').disabled=true;categories=[];$('auto-category').replaceChildren(new Option('读取分类中…',''));$('auto-properties').replaceChildren(node('legend','商品属性'));
  try{const x=await request(channel==='web_personal'?'publish-options':'categories',channel==='web_personal'?{method:'POST',body:JSON.stringify({title:'电影票代订',description:''})}:{},shop);if(epoch!==formEpoch||option!==optionsEpoch)return;categories=(x.items||[]).filter(c=>String(channel==='web_personal'?(c.catName||c.channelCatName||''):c.channelName||'').trim()==='电影票');$('auto-category').replaceChildren(new Option('请选择分类',''),...categories.map((c,i)=>new Option('电影票',String(i))));if(categories.length===1)$('auto-category').value='0';$('auto-properties').hidden=channel!=='web_personal';
   for(const card of x.propertyCards||[]){const group=node('div');group.append(node('p',card.propertyName+(card.required?'（必填）':'')));for(const v of card.values||[]){const label=node('label'),input=node('input');input.type='checkbox';input.dataset.propertyId=card.propertyId;input.value=v.valueId;input.onchange=()=>{if(input.checked&&!card.multiple)for(const other of group.querySelectorAll('input'))if(other!==input)other.checked=false;};label.append(input,document.createTextNode(v.valueName));group.append(label);}group.dataset.required=String(card.required===true);$('auto-properties').append(group);}
   if(!categories.length)throw Error('当前店铺没有可用的电影票分类');settingsReady=true;$('auto-v2-form-message').textContent='';
  }catch(e){if(epoch===formEpoch&&option===optionsEpoch)$('auto-v2-form-message').textContent=e.message;}finally{if(epoch===formEpoch&&option===optionsEpoch)$('auto-v2-save').disabled=!settingsReady;}
 }
 async function open(){
  ++formEpoch;formShop=context();if(!formShop)return;requestId=crypto.randomUUID();$('auto-v2-form').reset();$('auto-task-shop').textContent='当前店铺：'+(window.consoleContext.current.display_name||formShop);$('auto-task-lines').replaceChildren();addLine();$('auto-task-mode').onchange();$('auto-v2-dialog').showModal();$('auto-v2-form-message').textContent='正在读取店铺发布设置…';$('auto-v2-save').disabled=true;settingsReady=false;categories=[];showLocations([]);
  const epoch=formEpoch,shop=formShop;
  try{const [channels,address]=await Promise.all([request('publish-channels',{},shop),locationApi('publish_locations').catch(()=>({items:[]}))]);if(epoch!==formEpoch)return;const available=(channels.items||[]).filter(c=>c.available);$('auto-channel').replaceChildren(...available.map(c=>new Option(c.channel==='web_personal'?'闲鱼个人网页版':'闲鱼中台',c.channel)));if(channels.recommended&&available.some(c=>c.channel===channels.recommended))$('auto-channel').value=channels.recommended;showLocations(address.items||[]);if(!available.length)throw Error('当前店铺没有可用的发布通道');await loadCategories();}catch(e){if(epoch===formEpoch)$('auto-v2-form-message').textContent=e.message;}
 }
 async function init(){
  const initial=await window.consoleContext.ready.catch(()=>null);if(!initial||initial.platform!=='xianyu')return;
  $('auto-v2-refresh').onclick=()=>load();$('auto-v2-create').onclick=open;$('auto-v2-cancel').onclick=()=>{++formEpoch;$('auto-v2-dialog').close();};$('auto-add-line').onclick=()=>{if($('auto-task-lines').children.length<30)addLine();};$('auto-channel').onchange=loadCategories;
  $('auto-task-mode').onchange=()=>{const mode=$('auto-task-mode').value;$('auto-once-row').hidden=mode!=='once';$('auto-daily-row').hidden=mode!=='daily';$('auto-window-row').hidden=mode!=='window';$('auto-v2-time').required=mode==='once';$('auto-daily-time').required=mode==='daily';for(const id of ['auto-window-start','auto-window-end','auto-interval-minutes'])$(id).required=mode==='window';$('auto-v2-save').textContent=mode==='immediate'?'创建并立即执行':'保存自动发布任务';};
  $('auto-location-search').onclick=async()=>{const epoch=formEpoch;try{const x=await locationApi('read_catalog',{catalog_operation:'locations',input:{keywords:$('auto-location-query').value.trim()}});if(epoch!==formEpoch)return;const items=(x.data?.tips||[]).filter(t=>typeof t.adcode==='string'&&/^\d{6}$/.test(t.adcode)).map(t=>({divisionId:t.adcode,label:[t.name,t.district,t.address].filter(x=>typeof x==='string').join(' · ')}));showLocations(items);if(!items.length)$('auto-v2-form-message').textContent='没有找到地址，请补充城市或区县';}catch(e){if(epoch===formEpoch)$('auto-v2-form-message').textContent=e.message;}};
  $('auto-v2-form').onsubmit=async e=>{
   e.preventDefault();if(creating||!settingsReady)return;const submitEpoch=formEpoch;
   try{
    if(formShop!==context())throw Error('店铺已切换，请重新打开任务');
    const count=total();if(!Number.isSafeInteger(count)||count<1||count>100)throw Error('每批商品数量须为 1～100 个');
    const location=locations[Number($('auto-location').value)],category=categories[Number($('auto-category').value)];if($('auto-location').value===''||!location)throw Error('请搜索并选择商品所在地');if($('auto-category').value===''||!category)throw Error('请选择分类');
    if($('auto-channel').value==='web_personal'&&[...$('auto-properties').querySelectorAll('[data-required="true"]')].some(g=>!g.querySelector('input:checked')))throw Error('请填写必选商品属性');
    const lines=[...$('auto-task-lines').children].map(row=>{const kind=row.querySelector('[data-kind]').value,movie=row.querySelector('[data-movie]');return {kind,count:Number(row.querySelector('[data-count]').value),...(kind==='movie_specific'?{liangpiaoMovieId:Number(movie.value),movieName:movie.selectedOptions[0]?.textContent}:{})};});
    const mode=$('auto-task-mode').value,payload={requestId,name:$('auto-task-name').value,mode,runAt:mode==='once'?$('auto-v2-time').value+':00+08:00':undefined,dailyTime:$('auto-daily-time').value,windowStart:mode==='window'?$('auto-window-start').value:undefined,windowEnd:mode==='window'?$('auto-window-end').value:undefined,intervalMinutes:mode==='window'?Number($('auto-interval-minutes').value):undefined,lines,priceFen:Math.round(Number($('auto-price').value)*100),stock:Number($('auto-stock').value),requirement:$('auto-requirement').value,category:{...category,publishChannel:$('auto-channel').value,divisionId:location.divisionId,selectedProperties:[...$('auto-properties').querySelectorAll('input:checked')].map(i=>({propertyId:i.dataset.propertyId,valueId:i.value}))},confirmed:$('auto-confirm').checked};
    creating=true;$('auto-v2-save').disabled=true;await request('auto-publish/tasks',{method:'POST',body:JSON.stringify(payload)},formShop);if(submitEpoch===formEpoch){++formEpoch;$('auto-v2-dialog').close();}await load();
   }catch(e){if(submitEpoch===formEpoch)$('auto-v2-form-message').textContent=e.message+'。若网络中断，可刷新列表核对；本窗口再次提交不会重复创建。';}finally{creating=false;$('auto-v2-save').disabled=!settingsReady;}
  };
  document.querySelectorAll('[data-auto-filter]').forEach(b=>b.onclick=()=>{filter=b.dataset.autoFilter;document.querySelectorAll('[data-auto-filter]').forEach(v=>v.classList.toggle('active',v===b));render();});
  document.addEventListener('operations:shop',()=>{version++;formEpoch++;nextReadAt=0;readFailures=0;$('auto-v2-dialog').close();rows=[];legacy=[];render();if(!$('ops-auto-publishing').hidden)load();});
  setInterval(()=>{if(!document.hidden&&!$('ops-auto-publishing').hidden&&!$('auto-v2-dialog').open)load(true);},7000);
 }
 window.operationsAuto={load,taskPhase:phase,pollDelay};
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
