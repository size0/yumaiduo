/* Shared settings copy; source and target always carry full identities. */
(() => {
  const ready=new Set(),base=window.__DSH_BASE__||'/';let busy=false;
  window.shopPageReady=kind=>ready.has(kind);
  window.markShopReady=kind=>{ready.add(kind);document.querySelectorAll('[data-shop-push="'+kind+'"] button,[data-shop-push="'+kind+'"] select').forEach(e=>e.disabled=false);};
  const position=()=>{const main=document.querySelector('.app-main');if(main)document.documentElement.style.setProperty('--action-left',Math.max(12,main.getBoundingClientRect().left+24)+'px');};
  window.addEventListener('resize',position);position();
  document.querySelectorAll('[data-shop-push]').forEach(bar=>{
    bar.classList.add('floating-actions');const kind=bar.dataset.shopPush,tools=document.createElement('div');tools.className='shop-push-tools';
    tools.innerHTML='<span class="shop-push-caption">复制本页配置</span><select aria-label="推送目标店铺"><option value="">选择目标店铺</option></select><button type="button" class="btn primary">保存并推送</button><span class="push-feedback" role="status"></span>';
    bar.append(tools);bar.querySelectorAll('button,select').forEach(e=>e.disabled=true);
    const select=tools.querySelector('select'),status=tools.querySelector('[role=status]');
    window.consoleContext.ready.then(scope=>{
      for(const row of window.consoleContext.shops){if(window.consoleContext.same(row,scope))continue;
        select.add(new Option(({xianyu:'闲鱼',taobao:'淘宝',pinduoduo:'拼多多'}[row.platform])+' · '+(row.display_name||row.shop_id),JSON.stringify(window.consoleContext.identity(row))));}
      const tip=bar.querySelector('.push-tip');if(tip)tip.textContent=scope.shared?'当前为公共默认配置；已有独立配置的店铺不受影响。':'保存仅对当前店铺生效；复制会覆盖目标店铺的本页配置。';
    }).catch(e=>status.textContent=e.message);
    tools.querySelector('button').onclick=async()=>{
      if(busy||!ready.has(kind))return;if(!select.value){status.textContent='请先选择目标店铺';return;}
      const target=JSON.parse(select.value);busy=true;tools.querySelectorAll('button,select').forEach(e=>e.disabled=true);status.textContent='正在保存并复制…';
      try{if(!await window.saveShopPage(kind))throw Error('当前修改尚未保存，请检查保存提示');
        const response=await fetch(base+'api/config-push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,...target})});
        const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'复制失败');status.textContent='已复制到 '+select.selectedOptions[0].textContent;
      }catch(e){status.textContent='未完成：'+e.message;}finally{busy=false;tools.querySelectorAll('button,select').forEach(e=>e.disabled=false);}
    };
  });
})();
