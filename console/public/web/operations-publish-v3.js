(()=>{
 const $=id=>document.getElementById(id);let kind='movie_specific',movie=null,draftId=null,titles=[],images=[],activeImage=0,generating=false,draftShop='',imageLoadVersion=0;
 let draftVersion=0,publishing=false,terminal=false,categories=[],categoryEpoch=0,optionsLoading=false,channelEpoch=0,propertyContext=0;
 let posterGallery=null;let selectedPoster=null,promoVersion=0;const promoUrls=new Set();
 const imageCache=new window.GeneratedImageCache();
 let locationHistory=[],selectedLocation=null,locationEpoch=0,locationTimer=null,locationRows=[],locationIndex=-1,locationSaving=false,locationLoading=true;
 const locationBase=(window.__DSH_BASE__||'/').replace(/\/$/,'');
 async function locationApi(operation,payload,shop=$('ai-shop').value){
  const scope=window.consoleContext.current;
  if(scope.platform!=='xianyu'||String(scope.shop_id)!==shop)throw Error('店铺已切换，请重新选择地址');
  const identity={platform:'xianyu',tenant_id:scope.tenant_id,shop_id:shop,operation};
  const url=locationBase+'/api/operations';
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  try{const r=await fetch(payload?url:url+'?'+new URLSearchParams(identity),{...(payload?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...identity,...payload})}:{}),signal:controller.signal});
   const x=await r.json();if(!r.ok||x.ok===false)throw Error(x.error||'地址读取失败');return x;
  }catch(e){if(e.name==='AbortError')throw Error('地址请求超时，请重试');throw e;}finally{clearTimeout(timer);}
 }
 function closeLocations(){const box=$('ai-location-options');box.hidden=true;$('ai-location').setAttribute('aria-expanded','false');$('ai-location').removeAttribute('aria-activedescendant');locationIndex=-1;}
 function showLocations(items,title){
  const box=$('ai-location-options');box.replaceChildren();locationRows=items;locationIndex=-1;
  const header=document.createElement('div');header.className='ai-address-group';header.textContent=title;box.append(header);
  items.forEach((item,i)=>{const button=document.createElement('button');button.type='button';button.id='ai-location-option-'+i;button.setAttribute('role','option');button.setAttribute('aria-selected','false');button.textContent=item.label;button.addEventListener('mousedown',e=>e.preventDefault());button.onclick=()=>chooseLocation(item);box.append(button);});
  box.hidden=false;$('ai-location').setAttribute('aria-expanded','true');
 }
 async function loadLocationHistory(){
  const epoch=++locationEpoch,shop=$('ai-shop').value;clearTimeout(locationTimer);selectedLocation=null;locationHistory=[];locationSaving=false;locationLoading=true;$('ai-location').value='';closeLocations();controls();
  try{const x=await locationApi('publish_locations',null,shop);if(epoch!==locationEpoch||shop!==$('ai-shop').value)return;locationHistory=x.items||[];
   if(locationHistory[0]){selectedLocation=locationHistory[0];$('ai-location').value=selectedLocation.label;$('ai-location-hint').textContent='已选择历史地址，可输入新地址更换';}
   else $('ai-location-hint').textContent='输入地址搜索，或点击选择历史地址';
  }catch(e){if(epoch===locationEpoch)$('ai-location-hint').textContent='历史地址读取失败：'+e.message;}
  finally{if(epoch===locationEpoch){locationLoading=false;controls();}}
 }
 async function chooseLocation(item){
  if(publishing||generating||locationSaving)return;
  const epoch=++locationEpoch,shop=$('ai-shop').value;clearTimeout(locationTimer);selectedLocation={label:item.label,divisionId:item.divisionId};$('ai-location').value=item.label;closeLocations();locationSaving=true;controls();$('ai-location-hint').textContent='正在保存地址…';
  try{const x=await locationApi('save_publish_location',{location:selectedLocation},shop);if(epoch!==locationEpoch||shop!==$('ai-shop').value)return;locationHistory=x.items;$('ai-location-hint').textContent='已选择，发布时使用此地址';}
  catch(e){if(epoch===locationEpoch)$('ai-location-hint').textContent='地址历史保存失败：'+e.message;}
  finally{if(epoch===locationEpoch){locationSaving=false;controls();}}
 }
 async function searchLocations(query,epoch,shop){
  try{
   const x=await locationApi('read_catalog',{catalog_operation:'locations',input:{keywords:query}},shop);
   if(epoch!==locationEpoch||shop!==$('ai-shop').value||query!==$('ai-location').value.trim()||document.activeElement!==$('ai-location'))return;
   const seen=new Set(),items=[];
   for(const tip of x.data?.tips||[]){if(typeof tip.adcode!=='string'||!/^\d{6}$/.test(tip.adcode)||typeof tip.name!=='string'||!tip.name.trim())continue;const label=[tip.name,tip.district,tip.address].filter(v=>typeof v==='string'&&v.trim()).join(' · ').slice(0,240),key=tip.adcode+':'+label;if(!seen.has(key)){seen.add(key);items.push({label,divisionId:tip.adcode});}}
   showLocations(items,items.length?'搜索结果':'没有找到地址，请补充城市或区县');$('ai-location-hint').textContent=items.length?'请选择一个搜索结果':'请尝试更完整的地址';
  }catch(e){if(epoch===locationEpoch&&document.activeElement===$('ai-location')){showLocations([],'地址搜索失败');$('ai-location-hint').textContent=e.message;}}
 }
 function initLocations(){
  const input=$('ai-location');
  input.addEventListener('focus',()=>{if(!locationSaving)showLocations(locationHistory,locationHistory.length?'历史地址':'暂无历史地址，请输入关键词搜索');});
  input.addEventListener('click',()=>{if(!locationSaving&&$('ai-location-options').hidden)showLocations(locationHistory,locationHistory.length?'历史地址':'暂无历史地址，请输入关键词搜索');});
  input.addEventListener('input',()=>{const epoch=++locationEpoch,shop=$('ai-shop').value;selectedLocation=null;clearTimeout(locationTimer);controls();const query=input.value.trim();if(!query){showLocations(locationHistory,'历史地址');return;}if(query.length>120){showLocations([],'地址过长，请输入城市、区县或地标');return;}showLocations([],'正在搜索…');locationTimer=setTimeout(()=>searchLocations(query,epoch,shop),300);});
  input.addEventListener('keydown',e=>{if(e.key==='Escape'){closeLocations();return;}if($('ai-location-options').hidden)return;if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();if(!locationRows.length)return;locationIndex=locationIndex<0?(e.key==='ArrowDown'?0:locationRows.length-1):(locationIndex+(e.key==='ArrowDown'?1:-1)+locationRows.length)%locationRows.length;for(const [i,button] of [...$('ai-location-options').querySelectorAll('button')].entries())button.setAttribute('aria-selected',String(i===locationIndex));input.setAttribute('aria-activedescendant','ai-location-option-'+locationIndex);}else if(e.key==='Enter'&&locationIndex>=0){e.preventDefault();chooseLocation(locationRows[locationIndex]);}else if(e.key==='Tab')closeLocations();});
  document.addEventListener('pointerdown',e=>{if(!input.closest('.ai-address-field').contains(e.target))closeLocations();});
 }
 const esc=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const messages={FAIL_BIZ_PC_NOT_SUPPORT_PUBLISH_OR_EDIT:'闲鱼明确拒绝本次网页发布：该商品暂不支持网页发布，请到闲鱼 App 发布。不会自动换通道或重发。',WEB_DESCRIPTION_LENGTH:'个人网页版的标题和描述合并后须在5000字以内',WEB_MOVIE_CATEGORY_UNAVAILABLE:'网页版未返回可验证的电影票分类，请修改文案后刷新分类',WEB_PROPERTY_UNVERIFIED:'商品属性已变化，请刷新分类属性后重新选择',WEB_PROPERTY_SINGLE_ONLY:'该属性只允许选择一项',WEB_IMAGE_INVALID:'网页图片上传结果不完整，未提交发布任务',DELIVERY_REGION_REQUIRED:'请先搜索并选择商品所在地',PUBLISH_CHANNEL_UNAVAILABLE:'当前店铺暂不支持所选发布通道'};
 const friendly=t=>messages[t]||(String(t).startsWith('WEB_PROPERTY_REQUIRED:')?'请选择属性：'+String(t).split(':').slice(1).join(':'):t);
 const status=t=>{t=friendly(t);if($('ai-status'))$('ai-status').textContent=t;if($('ai-generation-status'))$('ai-generation-status').textContent=t;};

 function controls(){const busy=generating||publishing;$('ai-publish').disabled=busy||optionsLoading||!categories.length||!draftId||terminal||images.length!==2||!selectedLocation||locationSaving||locationLoading;$('ai-image-edit').disabled=busy||!draftId||terminal;$('ai-image-regenerate').disabled=busy||!draftId||terminal;$('ai-image-instruction').disabled=busy;$('ai-location').disabled=busy||locationSaving||locationLoading;for(const id of ['ai-title','ai-desc','ai-price','ai-stock','ai-category','ai-title-select'])$(id).disabled=publishing;$('ai-generate').disabled=busy||optionsLoading||!categories.length;$('ai-channel').disabled=busy||terminal;$('ai-web-properties').disabled=publishing||optionsLoading||terminal;$('ai-refresh-options').disabled=busy||optionsLoading||terminal;$('ai-shop').disabled=busy;$('ai-movie-select').disabled=busy||!movieOptions.length;document.querySelectorAll('[data-ai-kind]').forEach(b=>b.disabled=busy);}
 function clearDraft(){++propertyContext;for(const input of $('ai-web-properties').querySelectorAll('input'))input.checked=false;document.getElementById('ai-view-publish-task')?.remove();imageCache.clear();++imageLoadVersion;draftId=null;draftVersion=0;images=[];terminal=false;$('ai-image-tabs').replaceChildren();$('ai-image-stage').textContent='点击“一键生成”查看图片';controls();}
 async function request(path,payload,shop=draftShop){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),900000);try{const r=await fetch('/movie-ticket-publisher/api/'+path,{method:'POST',headers:{'content-type':'application/json','x-yumaiduo-shop-id':shop},body:JSON.stringify(payload),signal:controller.signal});const x=await r.json();if(!r.ok)throw Error(x.error||'请求失败');return x;}finally{clearTimeout(timer);}}
 const propertySelection=()=>[...$('ai-web-properties').querySelectorAll('input:checked')].map(input=>({propertyId:input.dataset.propertyId,valueId:input.value}));
 function renderProperties(cards,remember=[]){
  const field=$('ai-web-properties');field.replaceChildren();field.hidden=$('ai-channel').value!=='web_personal';if(field.hidden)return;
  const legend=document.createElement('legend');legend.textContent='商品属性（按实际情况选择）';field.append(legend);
  const hint=document.createElement('small');hint.textContent='不确定的属性留空，不自动承诺适用格式和观影时间。';field.append(hint);
  for(const card of cards||[]){
   const group=document.createElement('div');group.className='ai-property-group';const name=document.createElement('span');name.textContent=card.propertyName+(card.required?'（必填）':'');group.append(name);
   for(const value of card.values||[]){
    const label=document.createElement('label');label.className='ai-property-choice';const input=document.createElement('input');input.type='checkbox';input.value=value.valueId;input.dataset.propertyId=card.propertyId;input.checked=remember.some(x=>x.propertyId===card.propertyId&&x.valueId===value.valueId);
    input.onchange=()=>{if(input.checked&&!card.multiple)for(const other of group.querySelectorAll('input'))if(other!==input)other.checked=false;};
    label.append(input,document.createTextNode(value.valueName));group.append(label);
   }field.append(group);
  }
 }
 async function loadChannels(){
  const epoch=++channelEpoch,shop=$('ai-shop').value;++categoryEpoch;categories=[];optionsLoading=true;controls();
  try{
   const r=await fetch('/movie-ticket-publisher/api/publish-channels',{headers:{'x-yumaiduo-shop-id':shop}}),x=await r.json();if(!r.ok)throw Error(x.error||'读取发布通道失败');if(epoch!==channelEpoch||shop!==$('ai-shop').value)return;
   for(const option of $('ai-channel').options)option.disabled=!x.items?.some(c=>c.channel===option.value&&c.available===true);if(x.recommended&&x.items?.some(c=>c.channel===x.recommended&&c.available===true))$('ai-channel').value=x.recommended;
   if($('ai-channel').selectedOptions[0]?.disabled)$('ai-channel').value=[...$('ai-channel').options].find(o=>!o.disabled)?.value||'';
   if(!$('ai-channel').value)throw Error('PUBLISH_CHANNEL_UNAVAILABLE');
   await loadCategories();
  }catch(e){if(epoch===channelEpoch){optionsLoading=false;$('ai-channel-hint').textContent=friendly(e.message);controls();}}
 }
 async function loadCategories(){
  const epoch=++categoryEpoch,shop=$('ai-shop').value,channel=$('ai-channel').value,context=propertyContext,remember=propertySelection();categories=[];optionsLoading=true;controls();$('ai-category').replaceChildren(new Option('读取分类中…',''));
  $('ai-channel-hint').textContent=channel==='web_personal'?'网页发布会合并标题和描述；下架后不能重新上架，未开鱼小铺时无法完整编辑。':'中台保留独立标题和描述，使用行业分类。';
  try{
   let x;
   if(channel==='web_personal')x=await request('publish-options',{title:$('ai-title').value||((movie?.name||'')+'电影票代订'),description:$('ai-desc').value||''},shop);
   else{const r=await fetch('/movie-ticket-publisher/api/categories',{headers:{'x-yumaiduo-shop-id':shop}});x=await r.json();if(!r.ok)throw Error(x.error||'分类读取失败');}
   if(epoch!==categoryEpoch||shop!==$('ai-shop').value||channel!==$('ai-channel').value)return;
   categories=(x.items||[]).filter(c=>String(channel==='web_personal'?(c.catName||c.channelCatName||''):(c.channelName||'')).trim()==='电影票');
   $('ai-category').replaceChildren(...categories.map((c,i)=>new Option('电影票',String(i))));if(!categories.length)$('ai-category').add(new Option('暂无可验证的电影票分类',''));
   renderProperties(x.propertyCards||[],context===propertyContext?remember:[]);
  }catch(e){if(epoch===categoryEpoch){$('ai-category').replaceChildren(new Option('分类读取失败',''));renderProperties([]);status(e.message);}}
  finally{if(epoch===categoryEpoch){optionsLoading=false;controls();}}
 }
 const category=()=>{const c=categories[Number($('ai-category').value)];if(!c)return undefined;const address=selectedLocation?{divisionId:selectedLocation.divisionId}:{};return $('ai-channel').value==='web_personal'?{publishChannel:'web_personal',channelCatId:c.channelCatId,selectedProperties:propertySelection(),...address}:{...c,publishChannel:'middleware',...address};};
 async function changeImage(mode){if(generating||publishing||terminal||!draftId)return;const role=images[activeImage]?.role,instruction=$('ai-image-instruction').value.trim();if(mode==='edit'&&!instruction){status('请先填写这张图片需要怎么修改');$('ai-image-instruction').focus();return;}const snapshot=$('ai-image-instruction').value;generating=true;controls();status(mode==='edit'?'正在按要求修改当前图片，原图会保留至成功…':'正在重新生成当前图片…');try{const x=await request('generate',{action:'change_image',draftId,role,mode,instruction,version:draftVersion});draftVersion=x.draft.content_version;images=x.images;imageCache.clear();renderImages();if($('ai-image-instruction').value===snapshot)$('ai-image-instruction').value='';status('当前图片已更新，请检查效果后发布');}catch(e){status('图片修改未确认：'+e.message+'。原图仍保留；若请求超时，请先刷新核对草稿，不要重复生成。');}finally{generating=false;controls();}}
 function setKind(next){if(generating||publishing)return;clearDraft();posterGallery?.clear();kind=next;movie=null;selectedPoster=null;++promoVersion;for(const u of promoUrls)URL.revokeObjectURL(u);promoUrls.clear();$('ai-promo-assets').replaceChildren();$('ai-movie-select').value='';$('ai-selected-facts').textContent='';$('ai-promo-load').disabled=true;document.querySelectorAll('[data-ai-kind]').forEach(b=>{const active=b.dataset.aiKind===kind;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});$('ai-movie-card').hidden=kind!=='movie_specific';if(kind==='generic'||kind==='wanda_member'){movie=null;$('ai-movie-select').value='';status(kind==='wanda_member'?'万达会员座模板可直接生成，无需选择影片':'通用影片模板可直接生成');}else status('请选择影片后生成');}
 async function shops(){try{const x=await fetch('/movie-ticket-publisher/api/shops').then(r=>r.json());const html=(x.items||[]).map(v=>`<option value="${esc(v.unb||v.shopId||v.accountUnb)}">${esc(v.name||v.displayName||v.unb||v.shopId)}</option>`).join('');['ai-shop'].forEach(id=>{if($(id))$(id).innerHTML=html||'<option value="">暂无已授权店铺</option>';});const selected=String(window.consoleContext.current.shop_id||'');$('ai-shop').value=selected;const label=$('ai-shop').closest('label');if(label)label.classList.add('console-legacy-account');if(!selected||$('ai-shop').value!==selected)throw Error('当前店铺不在发布授权列表中');await Promise.all([loadChannels(),loadLocationHistory()]);}catch(e){status('读取店铺失败：'+e.message);}}
 let movieOptions=[];
 async function loadMovieOptions(){const select=$('ai-movie-select');select.disabled=true;select.replaceChildren(new Option('正在加载良票影片…',''));try{const result=[];for(const type of ['HOT','COMING']){let page=1;while(true){const r=await fetch('/movie-ticket-publisher/api/liangpiao/movies?type='+type+'&page='+page+'&pageSize=50');const x=await r.json();if(!r.ok||x.error)throw Error(x.error||'影片读取失败');const rows=x.list||[];result.push(...rows);if(rows.length<50||(Number.isFinite(Number(x.total))&&page*50>=Number(x.total)))break;if(page>=40)throw Error('影片列表过多，请稍后重试');page++;}}movieOptions=[...new Map(result.map(m=>[String(m.movieId),m])).values()];select.replaceChildren(new Option(movieOptions.length?'请选择影片':'暂无可用影片',''));for(const m of movieOptions)select.add(new Option(m.name,String(m.movieId)));select.disabled=false;}catch(e){select.replaceChildren(new Option('加载失败，请重新打开页面',''));status('良票影片读取失败：'+e.message);}}
 function selectMovie(m){if(generating||publishing)return;clearDraft();selectedPoster=null;movie=m;$('ai-selected-facts').textContent='已选择：'+m.name;$('ai-promo-load').disabled=false;status('已选择 '+m.name+'，可以生成商品');loadPromo();}
 async function loadPromo({refresh=false}={}){if(!movie||generating)return;selectedPoster=null;if(!posterGallery)posterGallery=new window.PosterGallery({host:$('ai-promo-assets'),status:$('ai-promo-status'),canSelect:()=>!generating,onSelect:asset=>{selectedPoster=asset.assetId;}});await posterGallery.load(movie.movieId,{refresh});}

 async function renderImages(){
  const version=++imageLoadVersion,tabs=$('ai-image-tabs'),stage=$('ai-image-stage');
  tabs.innerHTML=images.map((im,i)=>`<button type="button" class="${i===activeImage?'active':''}" data-image-index="${i}">${({main:'主图',process:'下单流程图'})[im.role]||'商品图 '+(i+1)}</button>`).join('');
  tabs.querySelectorAll('[data-image-index]').forEach(b=>b.onclick=()=>{activeImage=Number(b.dataset.imageIndex);renderImages();});
  const image=images[activeImage];if(!image){stage.textContent='本次生成没有可用图片';return;}
  stage.textContent='正在加载商品图片…';
  const loading=imageCache.load(draftId,draftShop,image);
  for(const other of images)if(other!==image)imageCache.load(draftId,draftShop,other).catch(()=>{});
  try {
   const url=await loading;if(version!==imageLoadVersion)return;
   const img=document.createElement('img');img.alt='商品图片';img.style='max-width:100%;max-height:440px;object-fit:contain';
   img.onerror=()=>{if(version===imageLoadVersion)stage.textContent='图片解码失败，请重新生成图片';};img.src=url;stage.replaceChildren(img);
  }catch(error){if(version===imageLoadVersion)stage.textContent=(error.name==='AbortError'?'图片加载超时':error.message)+'，点击商品图标签可重试';}
 }
 async function generate(){if(generating||publishing||optionsLoading||!categories.length)return;if(kind==='movie_specific'&&!movie){status('指定影片请先选择影片');return;}if(!$('ai-shop').value){status('请先选择已授权店铺');return;}generating=true;controls();$('ai-movie-select').disabled=true;$('ai-shop').disabled=true;document.querySelectorAll('[data-ai-kind]').forEach(b=>b.disabled=true);$('ai-generate').disabled=true;$('ai-generate').textContent='正在生成，请稍候…';status('正在生成图片和文案，请勿重复点击');const generationShop=$('ai-shop').value;const payload={kind,posterAssetId:kind==='movie_specific'?(selectedPoster??undefined):undefined,liangpiaoMovieId:kind==='movie_specific'?movie?.movieId:undefined,movieName:movie?.name||'',requirement:$('ai-cinema')?.value?('影院：'+$('ai-cinema').value):'',priceFen:Math.round(Number($('ai-price').value||25)*100),stock:Number($('ai-stock').value||100),category:category()};try{const r=await fetch('/movie-ticket-publisher/api/generate',{method:'POST',headers:{'content-type':'application/json','x-yumaiduo-shop-id':generationShop},body:JSON.stringify(payload)});const x=await r.json();if(!r.ok)throw Error(x.error||'生成失败');document.getElementById('ai-view-publish-task')?.remove();imageCache.clear();draftId=x.draft?.id;draftShop=x.draft?.shop_id||generationShop;draftVersion=x.draft.content_version;terminal=false;activeImage=0;titles=x.titleCandidates||x.copy?.titleCandidates||[];images=(x.images||[]).filter(im=>["main","process"].includes(im.role));$('ai-title-select').innerHTML=titles.map((t,i)=>`<option value="${i}">${esc(t)}</option>`).join('');$('ai-title').value=titles[0]||x.copy?.title||'';$('ai-desc').value=x.copy?.description||'';renderImages();for(const input of $('ai-web-properties').querySelectorAll('input'))input.checked=false;if($('ai-channel').value==='web_personal')await loadCategories();status('已生成，可修改图片和文案，确认后直接发布');}catch(e){status(e.message?.startsWith('CREATIVE_MODEL_NOT_FOUND:')?'生图模型不可用，请在创作设置中填写服务商支持的模型名称（当前：'+e.message.split(':')[1]+'）':e.message==='CREATIVE_HTTP_429'?'AI 服务限流（429），本次生成失败。请稍后再试。':e.message?.startsWith('BADWORDS_AI:')?'生成文案未通过检查（'+e.message.slice(12)+'）。请调整文案提示词，避免包含这些措辞；本次未发布商品。':e.message||'生成失败');}finally{generating=false;$('ai-movie-select').disabled=!movieOptions.length;$('ai-shop').disabled=false;document.querySelectorAll('[data-ai-kind]').forEach(b=>b.disabled=false);$('ai-generate').disabled=false;$('ai-generate').textContent='✦ 一键生成（图片 + 标题 + 文案）';controls();}}
 async function publish(){
  if(publishing||generating||optionsLoading||terminal||!draftId)return;if($('ai-shop').value!==draftShop){status('店铺已变更，请重新生成商品');return;}
  const payload={confirmed:true,version:draftVersion,title:$('ai-title').value,description:$('ai-desc').value,priceFen:Math.round(Number($('ai-price').value)*100),stock:Number($('ai-stock').value),category:category()};
  if(!selectedLocation||locationSaving||locationLoading){status('请先搜索并选择商品所在地');$('ai-location').focus();return;}if(!payload.title.trim()||!payload.description.trim()||!Number.isSafeInteger(payload.priceFen)||payload.priceFen<1||!Number.isSafeInteger(payload.stock)||payload.stock<1||!payload.category){status('请填写标题、描述、有效售价、库存和商品分类');return;}
  publishing=true;controls();status('正在保存当前内容并发布，请勿重复点击');
  try{
   const x=await request('drafts/'+encodeURIComponent(draftId)+'/publish-confirmed',payload);terminal=true;
   const publishedShop=draftShop,task=x.result?.task||x.response?.task,shopName=$('ai-shop').selectedOptions[0]?.textContent||draftShop;
   status(x.status==='PUBLISHED'?'商品已确认上架':x.status==='FAILED'?'发布失败：'+(x.error||'请查看任务记录'):task?.status==='QUEUED'?'已加入「'+shopName+'」任务队列，尚未执行（并非已上架）。任务号：'+task.id:task?.status==='PAUSED'?'发布任务已暂停，请查看该店任务记录':'发布结果尚未确认，请查看该店任务记录，不要重复发布');
   document.getElementById('ai-view-publish-task')?.remove();const view=document.createElement('button');view.id='ai-view-publish-task';view.type='button';view.textContent='查看「'+shopName+'」任务记录';view.style='width:100%;margin-top:8px';view.onclick=async()=>{view.disabled=true;try{if(!window.operationsNavigation?.showTasks)throw Error('任务导航尚未就绪，请在顶部切换店铺后查看任务记录');await window.operationsNavigation.showTasks(publishedShop,task?.id);}catch(e){status(e.message);}finally{view.disabled=false;}};$('ai-status').after(view);
  }
  catch(e){if(e.name==='AbortError'||/fetch|network|JSON/i.test(e.message))terminal=true;status('发布未确认：'+e.message+'，请先查看任务记录，确认结果后再操作');}
  finally{publishing=false;controls();}
 }
 async function init(){const platformScope=await window.consoleContext.ready.catch(()=>null);if(!platformScope||platformScope.platform!=="xianyu")return;initLocations();const refresh=document.createElement('button');refresh.id='ai-refresh-options';refresh.type='button';refresh.className='ai-options-refresh';refresh.textContent='刷新分类属性';refresh.onclick=loadCategories;$('ai-category').closest('label').after(refresh);$('ai-channel').addEventListener('change',()=>{if(!generating&&!publishing&&!terminal){renderProperties([]);loadCategories();}});const hint=document.createElement('p');hint.id='ai-generation-status';hint.setAttribute('role','status');hint.style='margin:10px 0;color:var(--text-dim);font-size:13px;line-height:1.6';$('ai-generate')?.closest('section')?.appendChild(hint);document.querySelectorAll('[data-ai-kind]').forEach(b=>b.onclick=()=>setKind(b.dataset.aiKind));$('ai-movie-select')?.addEventListener('change',e=>{const m=movieOptions.find(x=>String(x.movieId)===e.target.value);if(m)selectMovie(m);else{if(generating||publishing)return;clearDraft();posterGallery?.clear();movie=null;selectedPoster=null;++promoVersion;$('ai-selected-facts').textContent='';$('ai-promo-load').disabled=true;$('ai-promo-assets').replaceChildren();}});loadMovieOptions();$('ai-promo-load')?.addEventListener('click',()=>loadPromo({refresh:true}));$('ai-generate')?.addEventListener('click',generate);$('ai-title-select')?.addEventListener('change',e=>{$('ai-title').value=titles[Number(e.target.value)]||'';});$('ai-publish')?.addEventListener('click',publish);$('ai-image-edit').addEventListener('click',()=>changeImage('edit'));$('ai-image-regenerate').addEventListener('click',()=>changeImage('regenerate'));$('ai-shop').addEventListener('change',()=>{clearDraft();loadLocationHistory();loadChannels();status('店铺已切换，请重新生成商品');});shops();setKind('movie_specific');}
 window.addEventListener('pagehide',()=>imageCache.clear());
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
