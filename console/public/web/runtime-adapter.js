/* Compatibility boundary: original presentation, current Agent APIs only. */
(() => {
  'use strict';
  const nativeFetch=window.fetch.bind(window),webBase=new URL('.',document.currentScript.src);
  const apiBase=new URL('../api/',webBase);
  window.__DSH_BASE__=webBase.pathname;
  const ticketEmbed=new URLSearchParams(location.search).get('ticket_embed')==='1';
  const sdk=!ticketEmbed&&window.parent!==window?import(new URL('../plugin-sdk.js',webBase)).then(async({createPluginSdk})=>{const client=createPluginSdk();await client.ready();return client;}):null;
  const respond=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
  const read=async response=>{const data=await response.json();if(!response.ok||data.ok===false)throw Error(data.problems?.join('；')||data.message||data.error||'读取失败');return data;};
  const call=async(path,options,shop)=>{
    if(path!=='shops'&&window.consoleContext?.ready)await window.consoleContext.ready;
    const target=new URL(path,apiBase),current=new URL(location.href);
    if(path!=='shops'&&(shop||['platform','tenant_id','shop_id'].every(k=>current.searchParams.get(k))||path==='records'))for(const key of ['platform','tenant_id','shop_id']){const value=shop?shop[key]:current.searchParams.get(key);if(value)target.searchParams.set(key,value);}
    return sdk?sdk.then(client=>client.authedFetch('ui/api/'+path+target.search,options)):nativeFetch(target,options);
  };
  let settings=null,pricing=null,writeBlocked=false;
  let bootstrapPromise=null,shopsPromise=null;
  const bootstrap=(refresh=false)=>{if(refresh||!bootstrapPromise)bootstrapPromise=call('bootstrap').then(read).catch(error=>{bootstrapPromise=null;throw error;});return bootstrapPromise;};
  let scopePromise;
  const scope=()=>scopePromise||=(bootstrap().then(data=>{
    if(!data.connected||!['platform','tenant_id','shop_id'].every(key=>data.scope?.[key]))throw Error(data.access_mode==='direct'?'云端店铺数据暂未读取成功，请刷新重试。':'当前浏览器尚未连接工作台，请通过连接入口打开。');
    return data.scope;
  }).catch(error=>{scopePromise=null;throw error;}));
  const shopsRead=(refresh=false)=>{if(refresh||!shopsPromise)shopsPromise=call('shops').then(read).catch(error=>{shopsPromise=null;throw error;});return shopsPromise;};
  const settingsRead=async()=>settings=await call('business-settings').then(read);
  async function saveSettings(changes){
    if(writeBlocked)throw Error('上次保存未确认，请刷新页面读取后核对');
    if(!settings)await settingsRead();
    if(!Object.keys(changes).length)return settings;
    writeBlocked=true;
    const result=await read(await call('business-settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:settings.revision,changes})}));
    settings=result;writeBlocked=false;return result;
  }
  const featureFields={channel_reception:['enabled','customer_scope','test_buyers','reply_mode'],channel_purchase:['goods_url','auto_send_card','goods_id','sku_id','spec_name','quantity_unit_yuan','payment_match_mode'],manual:['close_after_hours','close_on_status'],call_manual:['keyword','reply'],recognize_quote:['auto_recognize','quote_ttl_minutes'],price_mismatch:['mode','message'],night_recognize:['start','end','message'],fish_reprice:['need_user_confirm','unique_command','confirm_keyword'],reply:['intelligent_qa_enabled'],message_delay:['enabled','min_ms','max_ms'],get_ticket_code:['keyword','no_ticket_reply'],fallback_quote:['enabled','mode','price_capped'],showtime_limit:['remaining_minutes','message'],ticket_release:['allow_seat_change','speed_slow','speed_fast','speed_flash'],ticket_premium:['enabled','cap_yuan']};
  const missingCapabilities={second_quote:'尚缺独立二次报价合同及价格重算，不能直接修改已送达报价。',urge_order:'尚缺报价后的定时消息队列。',reorder:'尚缺供应商采购执行与失败回执；结果未知时不能自动重下单。',order_intercept:'尚缺供应商订单拦截接口及结果回读。',order_auto_intercept:'尚缺退款事件与供应商拦截结果闭环。',order_ship:'尚缺出票回执与平台发货执行闭环。',order_refund:'尚缺退款决策、执行与结果回读闭环。',ticket_image:'万达使用出票工作台回传图，良票使用真实票码生成取票图；旧模板编辑尚未接入。',movie_remind:'尚缺已出票订单的定时提醒队列。',urge_receive:'尚缺平台收货状态与定时提醒队列。',urge_review:'尚缺交易完成状态与定时提醒队列。',blacklist:'尚缺本店黑名单状态的接口查询。'};
  const permissionFields={fish_reprice:{auto_reprice:'auto_reprice'},recognize_quote:{allow_probe:'allow_probe'}};
  featureFields.blacklist=['reply'];
  for(const kind of ['urge_order','urge_receive','urge_review'])featureFields[kind]=['delay_minutes','message'];
  featureFields.movie_remind=['advance_minutes','message'];
  featureFields.second_quote=['enabled','wait_seconds','discount_percent'];
  featureFields.order_ship=['auto_ship','force_ship','force_ship_reply'];
  featureFields.order_refund=['auto_refund_on','weekdays','time_start','time_end','delay_seconds'];
  featureFields.ticket_release.push('mode');
  featureFields.ticket_image=['enabled'];
  featureFields.amount_check=['offshelf_reply'];
  featureFields.order_intercept=['keyword','message'];
  featureFields.order_auto_intercept=['enabled','message'];
  featureFields.reply.push('greeting_configured','greeting_interval_hours','greeting_message_types');
  async function settingsLayout(){
    const [current,schema]=await Promise.all([settingsRead(),nativeFetch(new URL('settings-schema.json',webBase)).then(read)]);
    if(current.scope.platform==='xianyu')schema.groups=schema.groups.map(group=>({...group,sections:group.sections.filter(section=>section.key!=='channel_purchase')})).filter(group=>group.sections.length);
    const recognition=schema.groups.flatMap(group=>group.sections).find(section=>section.key==='recognize_quote');
    if(recognition&&!recognition.controls.some(control=>control.key==='allow_probe'))recognition.controls.push({key:'allow_probe',label:'允许 W+ 核价探针',control:'switch',hint:'缺少会员价时允许按准确座位核价；不执行付款或出票。'});
    for(const group of schema.groups)for(const section of group.sections)for(const control of section.controls){
      const keys=[control.key,...(control.keys||[]),...(control.pair?[control.pair]:[])];
      const permission=permissionFields[section.key]?.[control.key];
      const wired=!!permission||(section.key==='ticket_image'&&control.key==='template')||keys.every(key=>featureFields[section.key]?.includes(key));
      control.unwired=wired?'':missingCapabilities[section.key]||'当前 Agent 未接入此设置，不能修改。';
      if(section.key==='order_auto_intercept'){
        control.hint=control.key==='enabled'?'仅开启后新收到的官方退款申请触发；按该单冻结的出票记录核对并暂停交付，最多取消一次。历史事件不补执行，已出票需店家处理，不自动同意平台退款。':'在取消申请受理且仍核实结果时发送，并明确尚未确认成功；真正取消后另发结果。留空使用默认说明。';
        if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入退款事件与订单拦截。';
      }
      if(section.key==='order_intercept'){
        control.hint=control.key==='keyword'?'买家完整发送此指令才触发；留空关闭。仅处理本会话已绑定的良票订单，多笔时需订单卡。拦截后暂停交付，平台退款由店家处理。':'仅供应商详情确认已取消后发送；受理、超时和已出票均不会使用成功话术。不表示平台退款完成。';
        if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入订单拦截。';
      }
      if(section.key==='ticket_image'){
        control.hint='保存店主的取票说明图，原始票码图确认送达后再附发；说明图不代替票码，不重复触发发货或提醒。仅新交付生效，关闭或换图会取消旧待发说明图。';
        if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入真实票图交付，暂不附发说明图。';
      }
      if(section.key==='manual'&&control.key==='close_on_status'){control.hint='仅根据当前会话已绑定订单的官方状态自动恢复；未知状态继续人工，历史积压消息不重放。';if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入官方订单状态查询。';}
      if(section.key==='amount_check'){
        if(control.key==='verify_amount')control.unwired='订单金额始终强制核验，不能通过开关绕过。';
        else {control.hint='仅在消息关联商品的平台记录明确为已售、删除或下架时回复；留空关闭，读取失败继续正常接待，不根据买家文字猜状态，不截断已关联订单的处理。';if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入关联商品状态查询。';}
      }
      if(section.key==='ticket_release'&&control.key==='mode'){
        control.hint='自动仅处理新核实付款且绑定报价的良票订单，单笔最多四张；万达继续使用出票工作台。默认手动，切回手动停止未提交采购及自动发图，已提交订单继续只读同步。';
        if(!['xianyu','pinduoduo'].includes(current.scope.platform))control.unwired='当前平台尚未接入自动采购。';
        if(current.scope.platform==='pinduoduo')control.hint='仅处理开启自动后新生成、成功发送的下单卡及其官方已成团付款订单。按本店数量或金额规则核对后自动在良票放单，单笔最多四张；旧订单不补放，万达仍交出票工作台，未知结果不自动重试。';
      }
      if(section.key==='recognize_quote'&&control.key==='quote_priority')control.unwired='当前使用报价规则页配置；旧版专业/API/比价模式尚未接入。';
      if(section.key==='recognize_quote'&&control.key.startsWith('keyword_'))control.unwired='当前 Agent 直接理解买家文字，不使用旧版编号选择流程。';
      if(section.key==='reply'&&control.key==='greeting_configured'){
        control.greeting_message_types=current.values.features.reply.greeting_message_types;
        control.hint='招呼文案在回复文案页统一编辑；设置按钮只修改启用和触发类型，点击页面保存配置后生效。报价及选座图确认送达后再发招呼，不阻塞报价。';
      }
      if(section.key==='reply'&&control.key==='greeting_interval_hours')control.hint='按当前店铺同一买家计算，从真实招呼送达回执开始计时；0表示不限制间隔。仅报价模式、人工和黑名单不触发，未知发送不重试。';
      if(section.key==='reply'&&control.key!=='intelligent_qa_enabled'&&current.scope.platform!=='xianyu')control.unwired='本平台首次招呼发送尚未接入，当前只支持闲鱼。';
      if(section.key==='recognize_quote'&&control.key==='auto_recognize')control.hint='关闭后不自动处理新截图；不停止付款回执或已提交交易的同步。';
      if(section.key==='night_recognize')control.hint='支持跨零点，仅在本店报价后附加提醒，不阻止报价；话术留空关闭提醒。';
      if(section.key==='message_delay')control.hint='仅延迟普通回复和报价图，0–30000毫秒；不阻塞其他买家，不延迟交易回执。';
      if(section.key==='reply'&&control.key==='intelligent_qa_enabled')control.hint='关闭后不处理无购票任务的文字闲聊；截图报价、已存在任务的后续沟通继续处理。';
      if(section.key==='fish_reprice'&&current.scope.platform!=='xianyu')control.unwired='本平台不执行订单改价，使用核实商品卡按计价数量一次下单。';
      if(section.key==='fish_reprice'&&control.key==='need_user_confirm')control.hint='启用后额外要求本店确认指令；关闭仍需核验买家购买意愿、订单身份、座位与金额。';
      if(section.key==='fish_reprice'&&control.key==='unique_command')control.hint='唯一指令按当前报价生成；固定指令使用下方关键字。只有开启额外确认才会要求买家发送。';
      if(section.key==='get_ticket_code')control.hint='按当前买家、会话绑定的订单查询真实取票图，多笔订单需提供订单卡；良票原图未确认送达时不自动补发，不编造票码。';
      if(section.key==='blacklist'){control.hint='使用鱼麦多的租户内部买家黑名单；填写话术后启用查询，留空关闭。不是闲鱼官方拉黑。';if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入买家黑名单查询。';}
      if(['urge_order','movie_remind','urge_receive','urge_review'].includes(section.key)){
        control.hint={urge_order:'报价文字和图片确认送达后计时，0或话术留空关闭；买家再次发消息、确认、拍单或切换需求后取消旧提醒。',movie_remind:'真实取票图确认送达后，按开场时间提前提醒；0或话术留空关闭。',urge_receive:'真实取票图已送达，且首次核实平台已发货后计时；0或话术留空关闭，不代替平台收货。',urge_review:'真实取票图已送达，且首次核实交易成功后计时；0或话术留空关闭，不自动评价。'}[section.key]+'修改配置会取消旧待发提醒，只对新产生的业务生效。';
        if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入真实出票交付及订单状态，暂不自动提醒。';
      }
      if(section.key==='second_quote'){
        control.hint='仅对单组确定报价：送达后等待，重新核价，按旧规则优惠不超过已核实成本基础上的毛利。生成新报价保留旧记录；价格变化、成本缺失、买家再次发消息或已经拍单时取消，不自动改价。';
        if(current.scope.platform!=='xianyu')control.unwired='本平台二次报价尚未接入真实订单和报价执行链。';
      }
      if(section.key==='order_ship'){
        if(control.key==='auto_ship'){
          control.hint='支持已接出票工作台的万达订单及良票订单：真实取票图确认送达后核实票证、订单与实付金额，再标记无需物流发货。良票需在本版本重新启用并保存此开关；只对新交付生效，补发票码不触发，未知结果不重试。';
          if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入真实取票图回传和发货接口。';
        }else{
          control.hint='仅开启后新收到的退款申请：核实原订单已真实出票，拒绝当前待处理退款并确认平台回读后，再交付票图并发货。金额、身份、票证或拦截结果未知时交店家核实；确认平台已发货后才发此回复。';
          if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入强制发货。';
        }
      }
      if(section.key==='order_refund'){
        control.hint=control.key==='return_info'?'影票业务不使用实物退货地址。':'仅处理开启后新收到、属于当前 Agent 关联订单的官方全额退款申请。需有确定的失败或未采购证据，已出票、仍在执行或结果未知不自动退款。星期和时段按北京时间实际执行日；支持跨午夜，起止相同视为全天，延迟从收到申请起计算。配置变化撤销旧待执行任务。';
        if(current.scope.platform!=='xianyu')control.unwired='本平台尚未接入退款执行。';
        if(control.key==='return_info')control.unwired='影票业务不使用实物退货信息。';
      }
      if(current.scope.platform!=='xianyu'&&section.key==='channel_purchase'&&control.key==='payment_match_mode')control.unwired='当前已接入商品卡；本平台订单自动核对接入后启用此设置。';
      if(section.key==='channel_purchase'){
        section.name='下单商品与规格';section.desc=current.scope.platform==='xianyu'?'报价送达后发送本店商品卡。':'优先使用买家当前咨询商品；下方默认商品仅在没有来源商品时使用，可留空。';
        if(current.scope.platform!=='xianyu'&&['goods_id','goods_url','sku_id','spec_name'].includes(control.key)){
          control.label={goods_id:'默认商品编号（可选）',goods_url:'默认商品链接（可选）',sku_id:'默认规格编号（可选）',spec_name:'默认规格名称'}[control.key];
          control.hint='有明确进线商品时，读取该商品的真实规格和计价金额；没有来源商品才使用此处默认值。';
        }
      }
      if(section.key==='channel_reception'&&control.key==='reply_mode')control.hint='自动客服回复由当前 Agent 处理；仅报价卡片模式只发送确定报价。';
      if(current.scope.platform==='xianyu'&&section.key==='channel_reception'&&control.key==='customer_scope')control.hint='只影响当前店铺。指定名单外沿用原客服流程；选择全店后由新 Agent 接待全部买家。';
      if(current.scope.platform==='xianyu'&&section.key==='channel_reception'&&control.key==='test_buyers')control.hint='填写闲鱼数字买家编号，多个用换行或逗号分隔；不要填写昵称。';
      if(permission)control.value=current.values.permissions[permission];
      else if(wired){const values=current.values.features[section.key];control.value=values[control.key];if(control.keys)control.value_by_key=Object.fromEntries(control.keys.map(key=>[key,values[key]]));if(control.pair)control.pair_value=values[control.pair];}
    }
    return {...schema,ticket_image:current.ticket_image_asset||{},problems:[],derived:{},revision:current.revision};
  }
  async function scoped(url,body={}){
    const actual=await scope();
    for(const key of ['platform','tenant_id','shop_id']){
      const value=url.searchParams.get(key)||body[key];
      if(value&&String(value)!==String(actual[key]))throw Error('当前仅接入已授权试运行店铺，不能切换其他身份');
    }
    return actual;
  }
  function recordsView(data,url){
    const kind=url.searchParams.get('kind')==='quotes'?'quotes':'orders';
    const all=data[kind]||[],query=(url.searchParams.get('q')||'').trim().toLowerCase(),status=url.searchParams.get('status')||'all';
    const start=url.searchParams.get('start'),end=url.searchParams.get('end');
    const filtered=all.filter(row=>{
      const date=new Date(row.created_at);const day=Number.isNaN(+date)?'':new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      return (!query||JSON.stringify(row).toLowerCase().includes(query))&&(!start||day>=start)&&(!end||day<=end)&&(status==='all'||status==='TODAY'&&day===today||status==='LOSS'&&row.is_loss||row.bucket===status||row.status===status);
    });
    const offset=Math.max(0,Number(url.searchParams.get('offset'))||0),buckets={all:all.length};
    all.forEach(row=>{if(row.bucket)buckets[row.bucket]=(buckets[row.bucket]||0)+1;});
    return {...data,[kind]:filtered.slice(offset,offset+50),quote_summary:data.quotes,storage:{orders:true,quotes:true},counts:{orders:data.orders.length,quotes:data.quotes.length},buckets,delivery_candidates:[],page:{total:filtered.length,offset,size:50,more:offset+50<filtered.length}};
  }
  const shopSettingsRead=shop=>call('business-settings',undefined,shop).then(read);
  const shopSettingsSave=(shop,revision,enabled)=>call('business-settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision,changes:{reception:{enabled}}})},shop).then(read);
  window.agentWeb={call,read,scope,bootstrap,shopsRead,settingsRead,saveSettings,shopSettingsRead,shopSettingsSave,get settings(){return settings;}};
  window.fetch=async(input,init={})=>{
    const url=new URL(input instanceof Request?input.url:input,location.href);
    if(url.origin!==location.origin)return respond({error:'未接入外部请求'},403);
    const prefix=webBase.pathname+'api/';
    if(!url.pathname.startsWith(prefix))return nativeFetch(input,init);
    const endpoint=url.pathname.slice(prefix.length),method=(init.method||'GET').toUpperCase();
    let body={};try{if(init.body)body=JSON.parse(init.body);}catch{return respond({error:'JSON 无效'},400);}
    try{
      if(endpoint==='shops'&&method==='GET')return respond(await shopsRead());
      if(endpoint==='rules'){
        await scoped(url,body);
        if(method==='GET'){pricing=await call('pricing').then(read);writeBlocked=false;return respond({...pricing,scope:'shop'});}
        if(method==='PUT'){
          if(!pricing||writeBlocked)throw Error('请重新读取并核对规则后保存');
          writeBlocked=true;
          const result=await read(await call('pricing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:pricing.revision,rules:body.rules})}));
          pricing=result;writeBlocked=false;return respond(result);
        }
      }
      if(endpoint==='settings'){
        await scoped(url);
        if(method==='GET')return respond(await settingsLayout());
        if(method==='PUT'){
          const changes={};
          for(const [section,keys] of Object.entries(featureFields))for(const key of keys){
            if(settings?.scope?.platform==='xianyu'&&section==='channel_purchase')continue;
            const value=body[section]?.[key];
            if(value!==undefined&&JSON.stringify(value)!==JSON.stringify(settings?.values.features[section]?.[key]))((changes.features||={})[section]||={})[key]=value;
          }
          for(const [section,fields]of Object.entries(permissionFields))for(const [key,permission]of Object.entries(fields)){
            const value=body[section]?.[key];if(value!==undefined&&value!==settings?.values.permissions[permission])(changes.permissions||={})[permission]=value;
          }
          const guide=body.ticket_image?.template;
          if(typeof guide==='string'&&guide&&guide!=='模板1')changes.ticket_image_asset={name:document.querySelector('#sec-ticket_image input[data-key=template]')?.dataset.imageName||'取票说明图',data:guide};
          return respond({...await saveSettings(changes),derived:{},problems:[]});
        }
      }
      if(endpoint==='orders'&&method==='GET'){await scoped(url);return respond(recordsView(await call('records').then(read),url));}
      return respond({ok:false,error:'未接入',message:'此功能尚未接入新版 Agent，不会提交操作'},501);
    }catch(error){return respond({ok:false,error:error.message,problems:[error.message]},409);}
  };
  document.addEventListener('DOMContentLoaded',()=>{
    if(/\/(features|config)(\.html)?$/.test(location.pathname))import(new URL('manual-sessions.js',webBase)).then(m=>m.mountManualSessions(window.agentWeb)).catch(()=>{});
    const main=document.querySelector('.app-main main');
    if(main&&sdk){
      const bar=document.createElement('div');bar.className='agent-browser-access';
      const open=document.createElement('button');open.type='button';open.className='btn';open.textContent='在浏览器打开';
      const status=document.createElement('span');status.setAttribute('role','status');bar.append(open,status);main.prepend(bar);
      open.onclick=async()=>{
        const popup=window.open('about:blank','_blank');if(popup)popup.opener=null;
        open.disabled=true;status.textContent='正在连接独立工作台…';
        try{
          const current=location.pathname.split('/').pop().replace('.html','');
          const page=['shops','assistant','replies','qa','rules','quotes','orders','operations','features'].includes(current)?current:'orders';
          const result=await call('browser-session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({page})}).then(read);
          const target=new URL(result.url);
          if(target.protocol!=='https:'||target.pathname!=='/agent-console/connect')throw Error('连接地址无效');
          status.textContent='连接已创建，有效期 8 小时。';
          if(popup&&!popup.closed)popup.location.replace(target.href);
          else{const link=document.createElement('a');link.href=target.href;link.target='_blank';link.rel='noopener noreferrer';link.textContent='点击这里打开独立工作台';status.replaceChildren(link);}
        }catch(error){if(popup&&!popup.closed)popup.close();status.textContent=error.message;}finally{open.disabled=false;}
      };
    }
    if(main&&!sdk)bootstrap().then(data=>{
      const bar=document.createElement('section');bar.className='agent-browser-access';
      const text=document.createElement('p');
      if(data.access_mode==='public_preview'){
        bar.classList.add('needs-connection');text.textContent=(data.platform_connection?.registered===true?'鱼麦多云端接口已接入；':'')+'当前浏览器尚未授权查看店铺。请从鱼麦多插件点击“在浏览器打开”完成访问授权，无需另设账号密码。';
        const refresh=document.createElement('button');refresh.className='btn';refresh.textContent='我已连接，刷新';refresh.onclick=()=>location.reload();bar.append(text,refresh);
        document.querySelectorAll('main input,main textarea,main select,main button').forEach(input=>input.disabled=true);
      }else if(data.access_mode==='browser'){
        text.textContent='独立工作台已连接 · 当前浏览器有效期 8 小时';
        const logout=document.createElement('button');logout.className='btn';logout.textContent='断开此浏览器';
        logout.onclick=async()=>{logout.disabled=true;try{const response=await call('browser-session/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!response.ok)throw Error('断开失败，请重试');location.reload();}catch(error){text.textContent=error.message;logout.disabled=false;}};
        bar.append(text,logout);
      }else return;
      main.prepend(bar);
    }).catch(()=>{});
    const disable=(element)=>{element.disabled=true;element.setAttribute('aria-disabled','true');element.title='未接入新版 Agent';};
    const mark=container=>{if(!container)return;container.querySelectorAll('input,select,textarea,button').forEach(disable);const label=document.createElement('span');label.className='unwired-badge';label.textContent='未接入';container.prepend(label);};
    for(const id of ['btn-save-auth','btn-save-plug','btn-deliver'])mark(document.getElementById(id)?.closest('.card'));
    const credentialsCard=document.getElementById('btn-save-cred')?.closest('.card');
    if(credentialsCard){
      const body=credentialsCard.querySelector('.card-body'),note=document.getElementById('cred-note');
      if(body){
        const status=document.createElement('p'),explanation=document.createElement('p'),refresh=document.createElement('button');
        status.setAttribute('role','status');explanation.className='hint';refresh.className='btn';refresh.textContent='刷新接入状态';
        explanation.textContent='识图、查询与报价使用服务器凭证；买家售价按当前店铺报价规则计算。良票自动采购在功能设置的出票方式中显式开启，默认手动；万达继续使用出票工作台。凭证由服务端统一管理，此处不显示密钥。';
        body.replaceChildren(status,explanation,refresh);
        const update=async()=>{
          refresh.disabled=true;status.textContent='正在读取服务端配置…';if(note)note.textContent='读取中';
          try{
            const data=await call('business-settings').then(read),supplier=data.supplier_status?.liangpiao;
            if(!supplier||supplier.recognition_and_quote_wired!==true)throw Error('服务端尚未提供接入状态，请更新服务后刷新');
            const configured=supplier.credentials_configured===true;
            status.textContent=configured?'识图与报价接口已接入，服务端凭证已配置。':'识图与报价接口已接入，但服务端缺少凭证，暂不能调用。';
            if(note)note.textContent=configured?'报价已接入 · 凭证已配置':'待配置凭证';
            const hint=document.createElement('p');hint.className='hint';hint.textContent='此状态核对配置，不代表本次已发起接口连通性测试。';
            body.querySelector('[data-supplier-status-hint]')?.remove();hint.dataset.supplierStatusHint='true';body.append(hint);
          }catch(error){status.textContent='接入状态读取失败：'+error.message;if(note)note.textContent='状态待核查';}
          finally{refresh.disabled=false;}
        };
        refresh.onclick=update;void update();
      }
    }
    for(const element of document.querySelectorAll('[data-shop-push] select,[data-shop-push] button:not(#btn-save),#btn-push,#push-shop'))disable(element);
    const push=document.getElementById('push-hint');if(push)push.textContent='跨店推送未接入；仅保存当前试运行店铺。';
    const tip=document.querySelector('[data-shop-push="features"] .push-tip');if(tip)tip.textContent='仅保存当前店铺已接入的配置，未接入项不参与保存。';
    document.querySelectorAll('.ticket-nav-item[data-tab]').forEach(link=>link.removeAttribute('data-tab'));
    window.consoleContext?.ready.then(()=>{
      for(const button of document.querySelectorAll('.console-platforms button'))button.title='查看已关联店铺及当前平台配置';
      const account=document.querySelector('.console-account select');
      if(account){for(const option of [...account.options])if(option.textContent.includes('公共默认'))option.remove();}
    }).catch(()=>{});
  });
})();
