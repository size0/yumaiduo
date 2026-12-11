/* Progressive select control: retains native values, validation and change handlers. */
(()=>{
 'use strict';
 const controls=new Map();let active=null;
 const menu=document.createElement('div');menu.className='ops-select-menu';menu.setAttribute('popover','manual');menu.hidden=true;
 const search=document.createElement('input');search.type='search';search.placeholder='搜索选项…';search.setAttribute('aria-label','搜索选项');
 const list=document.createElement('div');list.id='ops-select-options';list.setAttribute('role','listbox');
 menu.append(search,list);document.body.append(menu);
 function close(focus=false){if(!active)return;const old=active;active=null;old.button.setAttribute('aria-expanded','false');if(menu.matches(':popover-open'))menu.hidePopover();menu.hidden=true;if(focus)old.button.focus();}
 function name(select){return select.getAttribute('aria-label')||[...(select.labels||[])].map(l=>l.childNodes[0]?.textContent||'').join(' ').trim()||'选择选项';}
 function sync(c){
  const selected=[...c.select.selectedOptions].map(o=>o.label).join('、')||'请选择';
  if(c.label.textContent!==selected)c.label.textContent=selected;
  if(c.button.disabled!==c.select.disabled)c.button.disabled=c.select.disabled;c.button.title=selected;c.button.setAttribute('aria-label',name(c.select)+'：'+selected);
  c.button.setAttribute('aria-required',String(c.select.required));
  if(c.wrapper.hidden!==c.select.hidden)c.wrapper.hidden=c.select.hidden;
  if(active===c&&c.select.disabled)close();
 }
 function position(){if(!active)return;const box=active.button.getBoundingClientRect();const width=Math.min(Math.max(box.width,260),window.innerWidth-24);
  menu.style.width=width+'px';menu.style.left=Math.max(12,Math.min(box.left,window.innerWidth-width-12))+'px';
  const below=window.innerHeight-box.bottom-12,above=box.top-12,up=below<220&&above>below;
  menu.style.maxHeight=Math.max(100,Math.min(380,up?above:below))+'px';
  menu.style.top=(up?Math.max(12,box.top-menu.offsetHeight-6):box.bottom+6)+'px';
 }
 function choose(index){if(!active)return;const c=active,option=c.select.options[index];if(!option||option.disabled||option.parentElement.disabled)return;
  if(c.select.multiple)option.selected=!option.selected;else c.select.selectedIndex=index;
  c.select.dispatchEvent(new Event('input',{bubbles:true}));c.select.dispatchEvent(new Event('change',{bubbles:true}));sync(c);
  if(!c.select.multiple)close(true);else render();
 }
 function render(){if(!active)return;const c=active,query=search.value.trim().toLocaleLowerCase();list.replaceChildren();list.setAttribute('aria-multiselectable',String(c.select.multiple));
  [...c.select.options].forEach((option,index)=>{
   if(option.hidden||query&&!option.label.toLocaleLowerCase().includes(query))return;
   const row=document.createElement('button');row.type='button';row.className='ops-select-option';row.setAttribute('role','option');row.setAttribute('aria-selected',String(option.selected));row.disabled=option.disabled||!!option.parentElement.disabled;
   const caption=document.createElement('span');caption.textContent=option.label;const check=document.createElement('span');check.textContent=option.selected?'✓':'';check.setAttribute('aria-hidden','true');row.append(caption,check);row.onclick=()=>choose(index);list.append(row);
  });
  if(!list.children.length){const empty=document.createElement('p');empty.textContent='没有匹配的选项';empty.className='ops-select-empty';list.append(empty);}position();
 }
 function open(c){if(c.select.disabled)return;close();active=c;sync(c);c.button.setAttribute('aria-expanded','true');search.value='';search.hidden=c.select.options.length<6;menu.hidden=false;
  if(menu.showPopover)menu.showPopover();render();position();
  if(!search.hidden)search.focus({preventScroll:true});else (list.querySelector('[aria-selected=true]:not(:disabled)')||list.querySelector('button:not(:disabled)'))?.focus({preventScroll:true});
 }
 function enhance(select){if(controls.has(select))return;
  const wrapper=document.createElement('span');wrapper.className='ops-select';select.before(wrapper);wrapper.append(select);select.classList.add('ops-native-select');select.tabIndex=-1;select.setAttribute('aria-hidden','true');
  const button=document.createElement('button');button.type='button';button.className='ops-select-trigger';button.setAttribute('role','combobox');button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls',list.id);
  const label=document.createElement('span'),arrow=document.createElement('span');arrow.textContent='⌄';arrow.className='ops-select-arrow';arrow.setAttribute('aria-hidden','true');button.append(label,arrow);wrapper.append(button);
  const c={select,wrapper,button,label};controls.set(select,c);sync(c);
  button.onclick=()=>active===c?close(true):open(c);
  button.onkeydown=e=>{if(['ArrowDown','ArrowUp','Enter',' '].includes(e.key)){e.preventDefault();open(c);}};
  select.addEventListener('change',()=>sync(c));select.addEventListener('invalid',e=>{e.preventDefault();button.focus();button.setAttribute('aria-invalid','true');});
  select.addEventListener('change',()=>button.removeAttribute('aria-invalid'));
 }
 search.oninput=render;
 menu.addEventListener('keydown',e=>{
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);return;}
  if(e.key==='Tab'){close();return;}
  const rows=[...list.querySelectorAll('button:not(:disabled)')],index=rows.indexOf(document.activeElement);
  if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)&&!(document.activeElement===search&&['Home','End'].includes(e.key))){e.preventDefault();let next=e.key==='Home'?0:e.key==='End'?rows.length-1:e.key==='ArrowDown'?Math.min(index+1,rows.length-1):Math.max(index-1,0);rows[next]?.focus();}
  if(e.key==='Enter'&&document.activeElement===search){e.preventDefault();rows[0]?.click();}
 });
 document.addEventListener('pointerdown',e=>{if(active&&!menu.contains(e.target)&&!active.wrapper.contains(e.target))close();},true);
 window.addEventListener('resize',()=>close());window.addEventListener('scroll',e=>{if(active&&!menu.contains(e.target))position();},true);
 function scan(){document.querySelectorAll('.ops-main select').forEach(enhance);for(const [select,c]of controls){if(!select.isConnected){if(active===c)close();controls.delete(select);}else sync(c);}}
 new MutationObserver(()=>scan()).observe(document.querySelector('.ops-main'),{childList:true,subtree:true,attributes:true,attributeFilter:['disabled','selected','hidden','label']});
 scan();setInterval(()=>{for(const c of controls.values())sync(c);},400);
})();
