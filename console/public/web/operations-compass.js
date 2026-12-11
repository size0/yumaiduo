/* Read-only product compass. Missing platform metrics remain missing. */
window.createOperationsCompass=({api,state,text,time,range})=>{
  const cache=new Map();let selection=0;
  const icons={eye:'<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',trend:'<path d="m3 17 6-6 4 4 8-10M15 5h6v6"/>',cart:'<path d="M2 3h3l3 12h11l3-9H6"/><circle cx="9" cy="20" r="1"/><circle cx="19" cy="20" r="1"/>'};
  function icon(name){const el=document.createElement('span');el.innerHTML='<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">'+icons[name]+'</svg>';return el;}
  function image(item){
    const box=text('span','暂无图片','ops-cover-empty');
    try{
      const url=new URL(item.coverPic,location.origin);
      if(url.protocol==='http:'&&(url.hostname==='alicdn.com'||url.hostname.endsWith('.alicdn.com')))url.protocol='https:';
      if(url.protocol!=='https:')return box;
      const img=document.createElement('img');img.src=url.href;img.alt=item.title||'商品图片';img.loading='lazy';img.referrerPolicy='no-referrer';
      img.onerror=()=>img.replaceWith(text('span','图片暂不可用','ops-cover-empty'));
      return item.coverPic?img:box;
    }catch{return box;}
  }
  async function snapshot(period,force=false){
    const key=[state.shop.tenant_id,state.shop.shop_id,period].join(':');
    if(force)cache.delete(key);
    if(!cache.has(key)){
      const pending=(async()=>{
        const first=await api('product_ranking',{dateType:period,page:1,pageSize:100}),items=[...first.items];
        for(let page=2;items.length<first.total;page++){
          const next=await api('product_ranking',{dateType:period,page,pageSize:100});
          if(next.syncedAt!==first.syncedAt||next.total!==first.total||!next.items.length)throw Error('统计快照已变化，请刷新');
          items.push(...next.items);
        }
        return {rows:new Map(items.map(i=>[String(i.itemId),i])),syncedAt:first.syncedAt};
      })();cache.set(key,pending);pending.catch(()=>{if(cache.get(key)===pending)cache.delete(key);});
    }
    return cache.get(key);
  }
  const dialog=document.createElement('dialog');dialog.className='ops-compass';dialog.setAttribute('aria-label','商品数据罗盘');document.body.append(dialog);
  dialog.addEventListener('close',()=>selection++);
  let backdropPress=false;
  function outside(event){
    const box=dialog.getBoundingClientRect();
    return event.target===dialog&&(event.clientX<box.left||event.clientX>=box.right||
      event.clientY<box.top||event.clientY>=box.bottom);
  }
  dialog.addEventListener('pointerdown',event=>{backdropPress=outside(event);});
  dialog.addEventListener('pointercancel',()=>{backdropPress=false;});
  dialog.addEventListener('click',event=>{
    if(backdropPress&&outside(event))dialog.close();
    backdropPress=false;
  });
  function metric(label,value,sub,color){const card=text('div','',`compass-metric ${color}`);card.append(text('span',label),text('strong',value??'—'),text('small',sub));return card;}
  function pairs(title,values){const section=text('section','','compass-section');section.append(text('h3',title));const list=document.createElement('dl');for(const [label,value]of values){const row=document.createElement('div');row.append(text('dt',label),text('dd',value??'—'));list.append(row);}section.append(list);return section;}
  async function open(item){
    const token=++selection,epoch=state.epoch;
    dialog.replaceChildren();const head=text('header','','compass-head'),identity=text('div','','ops-item');identity.append(image(item));
    const name=text('div','');name.append(text('strong',item.title||item.itemId),text('small','商品 ID '+item.itemId));identity.append(name);
    const close=text('button','×','ops-close');close.setAttribute('aria-label','关闭数据罗盘');close.onclick=()=>dialog.close();head.append(identity,close);
    const tabs=text('nav','','compass-periods'),body=text('div','','compass-body'),foot=text('footer','');
    const refresh=text('button','刷新数据');foot.append(text('span','平台离线统计，以实际统计日期为准。'),refresh);dialog.append(head,tabs,body,foot);
    if(!dialog.open)dialog.showModal();let current='recent7d',loadSequence=0;
    async function load(period,force=false){
      current=period;const load=++loadSequence;
      tabs.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.period===period)));
      body.replaceChildren(text('p','正在读取数据…'));
      try{
        const data=await snapshot(period,force);
        if(token!==selection||epoch!==state.epoch||load!==loadSequence)return;
        const r=data.rows.get(String(item.itemId));body.replaceChildren(text('p',`最近同步：${time(data.syncedAt)}`,'compass-meta'));
        if(!r){body.append(text('p','该商品在此统计窗口暂无数据，不能视为零。'));return;}
        body.append(text('p','实际统计：'+range(r.realDateRange),'compass-meta'));
        const cards=text('div','','compass-metrics');cards.append(metric('曝光量',r.showPv,`${r.showUv??'—'} UV`,'amber'),metric('详情访客',r.ipvUv,`${r.ipv??'—'} PV`,'green'),metric('支付订单',r.payOrdCnt,`${r.payByrCnt??'—'} 买家`,'rose'),metric('咨询人数',r.chatUv,'UV','amber'));body.append(cards);
        body.append(pairs('成交数据',[['支付金额（元）',r.payAmt],['支付订单',r.payOrdCnt],['支付买家',r.payByrCnt],['详情 → 支付转化率',r.ipvPayUcvr]]));
        body.append(pairs('流量明细',[['曝光量（PV）',r.showPv],['曝光人数（UV）',r.showUv],['详情浏览量（IPV）',r.ipv],['详情访客（UV）',r.ipvUv],['咨询人数',r.chatUv],['在架天数',r.daysOnShelf]]));
        body.append(text('p','退款：鱼麦多提供单笔退款查询；当前商品罗盘接口未返回按近1／7／30天汇总的退款指标。','compass-meta'));
      }catch(e){if(token===selection&&epoch===state.epoch&&load===loadSequence)body.replaceChildren(text('p','数据读取失败：'+e.message));}
    }
    for(const [period,label] of [['recent1d','近1天'],['recent7d','近7天'],['recent30d','近30天']]){const b=text('button',label);b.dataset.period=period;b.onclick=()=>load(period);tabs.append(b);}
    refresh.onclick=()=>load(current,true);await load(current);
  }
  function cell(item){
    const td=document.createElement('td'),button=text('button','','ops-compass-summary');button.title='查看数据罗盘详情（近7天）';button.setAttribute('aria-label','查看 '+(item.title||item.itemId)+' 数据罗盘');
    const values=[];for(const [label,name,color] of [['曝光','eye','amber'],['访客','trend','green'],['成交','cart','rose']]){const span=text('span','',color),value=text('strong','—');span.title=label;span.append(icon(name),value);button.append(span);values.push(value);}
    td.append(button);button.onclick=()=>open(item);const epoch=state.epoch;
    snapshot('recent7d').then(data=>{
      if(epoch!==state.epoch)return;const row=data.rows.get(String(item.itemId));
      [row?.showPv,row?.ipvUv,row?.payOrdCnt].forEach((v,i)=>values[i].textContent=v??'—');
      if(!row)button.title='当前窗口暂无该商品数据；点击选择其他窗口';
    }).catch(e=>{if(epoch===state.epoch)button.title='统计读取失败，点击重试：'+e.message;});return td;
  }
  return {cell,image,close:()=>{if(dialog.open)dialog.close();},invalidate:()=>cache.clear()};
};
