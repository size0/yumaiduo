/* Controllers for the copied pages. Old workflow controllers are intentionally not loaded. */
(() => {
  const page=location.pathname.split('/').pop().replace('.html',''),api=window.agentWeb;
  const dirty=new Set();
  window.addEventListener('beforeunload',event=>{if(dirty.size){event.preventDefault();event.returnValue='';}});
  const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;};
  const disable=container=>{if(!container)return;for(const el of container.querySelectorAll('input,select,textarea,button')){el.disabled=true;el.title='未接入新版 Agent';el.setAttribute('aria-disabled','true');}const badge=node('span','unwired-badge','未接入');container.prepend(badge);};
  const notice=text=>{const el=node('p','agent-runtime-note',text);document.querySelector('main').prepend(el);return el;};
  const fail=error=>notice('读取失败：'+error.message+'。未提交任何操作。');
  async function assistant(){return window.renderAgentSettings({api,page,dirty});}
  async function shops(refresh=false){
    const body=document.getElementById('shops-body'),cloud=document.getElementById('cloud-api-status'),reload=document.getElementById('btn-reload');
    reload.onclick=()=>shops(true).catch(fail);reload.disabled=true;
    const message=text=>{const tr=node('tr'),cell=node('td','od-empty',text);cell.colSpan=6;tr.append(cell);body.replaceChildren(tr);};
    message('正在通过鱼麦多云端接口读取店铺…');
    try{
      const bootstrap=await api.bootstrap(refresh),connection=bootstrap.platform_connection;
      cloud.textContent=connection?.registered===true?'云端插件已注册 · '+(connection.can_send===true?'消息接口具备发送权限':'消息发送权限待核查'):connection?.registered===false?'云端插件尚未完成注册':connection?.error||'云端接口状态正在核查';
      if(bootstrap.access_mode==='public_preview'){
        message('当前浏览器尚未授权查看店铺。请从鱼麦多插件点击“在浏览器打开”；鱼麦多接口在云端运行，无需本地助手。');
        document.getElementById('list-note').textContent='等待浏览器访问授权';return;
      }
      const directory=await api.shopsRead(refresh);
      const current=await window.consoleContext?.ready;
      const rows=directory.shops.filter(shop=>(!current?.platform||shop.platform===current.platform)&&(!current?.shop_id||shop.shop_id===current.shop_id));body.replaceChildren();
      const key=shop=>JSON.stringify([shop.platform,shop.tenant_id,shop.shop_id]);
      const configs=new Map(await Promise.all(rows.filter(shop=>shop.agent_trial||shop.agent_managed).map(async shop=>{
        try{return [key(shop),await api.shopSettingsRead(shop)];}catch{return [key(shop),null];}
      })));
      const labels={online:'在线',offline:'离线',risk_pending:'风险待核验',disabled:'已停用'};
      for(const shop of rows){
        const tr=node('tr'),name=node('td'),title=node('b','',shop.display_name||shop.shop_id);name.append(title,node('div','dim',({xianyu:'闲鱼',taobao:'淘宝 · 千牛',pinduoduo:'拼多多'})[shop.platform]+' · '+shop.shop_id));tr.append(name);
        const platform=shop.platform_status?(labels[shop.platform_status]||'接口状态：'+shop.platform_status):shop.platform_enabled?'平台已启用':'平台已停用';
        const channel=shop.platform!=='xianyu',state=String(shop.connection_state||'UNKNOWN').toUpperCase();
        const connection=channel?({CONNECTED:'本机与云端已连接',STALE:'连接已过期',DISCONNECTED:'已断开连接',UNKNOWN:'连接待核验'})[state]||'连接待核验':directory.connection?.registered===true?'云端 API 已接入':'云端接口待核查';
        const messageState=channel?('最后在线：'+(shop.last_seen?new Date(shop.last_seen).toLocaleString('zh-CN'):'暂无')):shop.im_enabled?'平台消息服务已启用':'平台消息服务未启用';
        for(const value of [channel?(shop.enabled===true?'店铺已关联':'关联已停用'):platform,connection,'',messageState,shop.area||'—'])tr.append(node('td','',value));
        const cell=tr.children[3],toggle=node('button','switch'),label=node('div','dim');
        toggle.type='button';toggle.setAttribute('role','switch');toggle.setAttribute('aria-label',(shop.display_name||shop.shop_id)+' 店铺启动开关');
        let saved=configs.get(key(shop));
        const render=enabled=>{toggle.classList.toggle('on',enabled);toggle.setAttribute('aria-checked',String(enabled));label.textContent=enabled?'已启动':'已停止';};
        render(saved?.values?.reception?.enabled===true);
        if(!(shop.agent_trial||shop.agent_managed)){toggle.disabled=true;toggle.setAttribute('aria-disabled','true');label.textContent='未接入';toggle.title='此店铺尚未接入当前 Agent';}
        else if(typeof saved?.values?.reception?.enabled!=='boolean'||typeof saved.revision!=='string'){toggle.disabled=true;label.textContent='读取失败，请刷新';}
        else toggle.onclick=async()=>{
          toggle.disabled=true;label.textContent='正在保存…';const next=!saved.values.reception.enabled;
          try{
            const result=await api.shopSettingsSave(shop,saved.revision,next);
            if(result.values?.reception?.enabled!==next||typeof result.revision!=='string')throw Error('保存结果未确认');
            saved=result;render(next);toggle.disabled=false;
          }catch(error){label.textContent=error.message+'；请刷新核对';toggle.title=label.textContent;}
        };
        cell.append(toggle,label);
        body.append(tr);
      }
      if(!rows.length)message('当前平台没有已关联店铺，请核对店铺授权和本机连接。');
      document.getElementById('list-note').textContent=rows.length+' 家 · 来源：真实平台目录和本机连接心跳';
      if(directory.channel_error)cloud.textContent+='；'+directory.channel_error;
    }catch(error){message('店铺查询失败：'+error.message);document.getElementById('list-note').textContent='未获取店铺数据';}
    finally{reload.disabled=false;}
  }
  if(['assistant','index','replies'].includes(page))assistant().catch(fail);
  else if(page==='shops')shops().catch(fail);
  else {document.querySelectorAll('main input,main textarea,main select,main button').forEach(el=>{if(el.closest('.console-context'))return;el.disabled=true;el.title='未接入新版 Agent';el.setAttribute('aria-disabled','true');});document.querySelectorAll('main .card').forEach(disable);notice('此页面保留原版布局，业务功能未接入新版 Agent。');}
})();
