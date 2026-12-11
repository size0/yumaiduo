/* One platform/shop context for the existing console and its shared settings. */
(() => {
  'use strict';
  const platforms = {xianyu:'闲鱼', taobao:'淘宝', pinduoduo:'拼多多'};
  const keys = ['platform', 'tenant_id', 'shop_id'];
  const storageKey = 'ticket-console-scope-v1';
  const originalFetch = window.fetch.bind(window);
  const initial = new URL(location.href);
  const ticketEmbed = initial.searchParams.get('ticket_embed') === '1';
  const base = window.__DSH_BASE__ || '/';
  const recordPage = /\/(orders|quotes)(\.html)?$/.test(initial.pathname);
  const shopsPage = /\/(shops(\.html)?)?$/.test(initial.pathname);
  const configPage = /\/(assistant|replies|index\.html|features|config(\.html)?|qa(\.html)?)$/.test(initial.pathname);
  let current = null, directory = [], changing = false, editVersion = 0;
  const dirty = new Map();
  const bar = document.createElement('div');
  bar.className = 'console-context';
  bar.innerHTML = '<nav class="console-platforms" aria-label="平台切换"></nav>' +
    '<label class="console-account">当前账号 <select aria-label="当前账号" disabled><option>正在读取店铺…</option></select></label>' +
    '<span class="console-scope-note" role="status"></span>';
  const main = document.querySelector('.app-main main') || document.querySelector('.app-main');
  if (!main) return;
  main.prepend(bar);
  const select = bar.querySelector('select'), note = bar.querySelector('[role=status]');
  const same = (a,b) => keys.every(k => String(a?.[k] || '') === String(b?.[k] || ''));
  const identity = row => ({platform:row.platform || 'xianyu', tenant_id:String(row.tenant_id || ''), shop_id:String(row.shop_id || '')});
  const valid = row => platforms[row.platform] && row.tenant_id && row.shop_id;
  const optionsFor = platform => directory.filter(row => row.platform === platform);
  function scopedURL(url, scope) {
    const u = new URL(url, location.href);
    keys.forEach(k => u.searchParams.delete(k));
    u.searchParams.delete('scope');
    if (scope?.shared) u.searchParams.set('scope', 'shared');
    else if (scope) keys.forEach(k => { if (scope[k]) u.searchParams.set(k, scope[k]); });
    return u;
  }
  function navigation() {
    document.querySelectorAll('.ticket-sidebar a[href],.ticket-nav-item[href]').forEach(link => {
      const u = new URL(link.getAttribute('href'), document.baseURI);
      if (u.origin !== location.origin) return;
      const target = current ? scopedURL(u, current) : u;
      if (ticketEmbed && target.pathname.startsWith('/agent-console/web/')) {
        target.searchParams.set('ticket_embed', '1');
      }
      link.href = target.href;
    });
  }
  if (ticketEmbed) navigation();
  function draw() {
    const available = optionsFor(current.platform);
    select.replaceChildren();
    if (recordPage || shopsPage) {
      const option = new Option('全部' + platforms[current.platform] + '店铺', '');
      select.add(option);
    }
    for (const row of available) select.add(new Option(row.display_name || row.shop_name || row.shop_id, JSON.stringify(identity(row))));
    if (configPage) select.add(new Option('公共默认配置（所有平台）', '__shared__'));
    if (!available.length && !configPage && !recordPage && !shopsPage) select.add(new Option('暂无已授权店铺', ''));
    select.value = current.shared ? '__shared__' : current.shop_id ? JSON.stringify(identity(current)) : '';
    select.disabled = changing || (!available.length && !configPage);
    bar.querySelectorAll('[data-console-platform]').forEach(button => {
      const active = !current.shared && button.dataset.consolePlatform === current.platform;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    note.textContent = current.shared ? '所有平台共用的默认配置；已有独立配置的店铺不受影响' : !available.length
      ? '该平台暂无已授权店铺，请先到店铺管理连接账号'
      : configPage || /\/rules(\.html)?$/.test(initial.pathname)
        ? '仅保存到当前店铺；未单独设置的项目沿用公共配置' : '';
    navigation();
  }
  async function change(scope) {
    if (changing || same(current, scope) && !!current.shared === !!scope.shared) return;
    if (dirty.size && !confirm('当前页面有未保存的修改，放弃修改并切换？')) { draw(); return; }
    changing = true;
    location.assign(scopedURL(location.href, scope).href);
  }
  for (const [platform, label] of Object.entries(platforms)) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = label; button.dataset.consolePlatform = platform;
    button.onclick = () => {
      if (!current) return;
      const first = optionsFor(platform)[0];
      change(recordPage || shopsPage ? {platform,tenant_id:'',shop_id:''} : first ? identity(first) : {platform,tenant_id:'',shop_id:''});
    };
    bar.querySelector('nav').append(button);
  }
  select.onchange = () => change(select.value === '__shared__'
    ? {platform:current.platform, tenant_id:'', shop_id:'', shared:true}
    : select.value ? JSON.parse(select.value) : {platform:current.platform,tenant_id:'',shop_id:''});
  document.addEventListener('input', event => {
    const field = event.target;
    if (!configPage || bar.contains(field) || !field.matches('input,textarea,select')) return;
    let group = 'features';
    if (field.id.startsWith('cred-')) group = 'credentials';
    else if (/\/qa(\.html)?$/.test(initial.pathname)) group = 'qa';
    else if (field.closest('#panel-assistant')) group = ['model-protocol','model-base','custom-model','apikey'].includes(field.id)
      ? 'model' : 'assistant:' + (field.id || field.name);
    else if (field.closest('#modal') || field.closest('#panel-replies')) group = 'templates';
    dirty.set(group, ++editVersion);
  });
  function markSaved(group, version) {if (dirty.get(group) <= version) dirty.delete(group);}
  const ready = originalFetch(base + 'api/shops').then(async response => {
    const data = await response.json();
    if (!response.ok || data.ok === false || !Array.isArray(data.shops)) throw Error(data.error||data.message||'店铺接口暂不可用，请刷新重试');
    directory = data.shops.map(row => ({...row, ...identity(row)})).filter(valid);
    const unique = new Set();
    directory = directory.filter(row => { const key = JSON.stringify(identity(row)); if (unique.has(key)) return false; unique.add(key); return true; });
    const requested = Object.fromEntries(keys.map(k => [k, initial.searchParams.get(k) || '']));
    // Old plugin links carry shop_id alone. Complete it only from the trusted directory.
    if (requested.shop_id && !requested.tenant_id) {
      const matches=directory.filter(row=>row.shop_id===requested.shop_id&&(!requested.platform||row.platform===requested.platform));
      if(matches.length===1)Object.assign(requested,identity(matches[0]));
    }
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch (_) { /* Storage is optional. */ }
    if (initial.searchParams.get('scope') === 'shared' && configPage) current = {platform:'xianyu',tenant_id:'',shop_id:'',shared:true};
    else if (initial.searchParams.has('platform') || requested.tenant_id || requested.shop_id) {
      requested.platform ||= 'xianyu';
      if (!platforms[requested.platform] || keys.some(k => initial.searchParams.getAll(k).length > 1)
          || !!requested.tenant_id !== !!requested.shop_id) throw Error('店铺选择不完整，请从店铺管理重新选择');
      if (requested.shop_id && !directory.some(row => same(row, requested))) throw Error('当前账号无权访问所选店铺');
      current = requested.shop_id || recordPage || shopsPage ? requested : identity(optionsFor(requested.platform)[0] || requested);
    } else if (saved && platforms[saved.platform] && (!saved.shop_id && (recordPage || shopsPage) || directory.some(row => same(row, saved)))) current = identity(saved);
    else if (saved && platforms[saved.platform]) current = identity(optionsFor(saved.platform)[0] || {platform:saved.platform});
    else current = recordPage || shopsPage ? {platform:'xianyu',tenant_id:'',shop_id:''} : identity(directory.find(row => row.platform === 'xianyu') || directory[0] || {platform:'xianyu'});
    if (!current.shared) { try { localStorage.setItem(storageKey, JSON.stringify(identity(current))); } catch (_) { /* Optional. */ } }
    history.replaceState(history.state, '', scopedURL(location.href, current));
    draw();
    document.dispatchEvent(new CustomEvent('console:ready', {detail:current}));
    return current;
  }).catch(error => {
    note.textContent = error.message; select.replaceChildren(new Option(error.message.includes('授权')?'浏览器未授权':'店铺读取暂不可用', '')); select.disabled = true;
    throw error;
  });
  // Prevent an unhandled rejection on a page which only displays the directory.
  ready.catch(() => {});
  window.consoleContext = {ready, get current() {return current && {...current};}, get shops() {return directory.map(row => ({...row}));}, identity, same, change,
    savePoint: () => editVersion, markSaved};
  window.fetch = async (input, init = {}) => {
    const saveVersion = editVersion;
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin) return originalFetch(input, init);
    const endpoint = url.pathname.replace(/\/$/, '').split('/').pop();
    const settingsAPI = /\/api\/(assistant|settings|templates|qa|rules|model-test|config-push|preview\/[^/]+)$/.test(url.pathname);
    const recordsAPI = /\/api\/(orders|quotes)$/.test(url.pathname);
    const sharedWrite = /\/api\/(credentials|model-key)$/.test(url.pathname);
    if (!settingsAPI && !recordsAPI && !sharedWrite) return originalFetch(input, init);
    const scope = sharedWrite ? {shared:true} : await ready;
    if (!scope.shared && !scope.shop_id && !recordsAPI) throw Error('请先选择当前平台的已授权店铺');
    const explicit = keys.some(k => url.searchParams.has(k));
    if (!explicit && !scope.shared) {
      let target = scope;
      // A rules copy writes the explicitly chosen target, not the page's source.
      if (endpoint === 'rules' && typeof init.body === 'string') {
        const body = JSON.parse(init.body);
        if (body.shop_id || body.tenant_id || body.platform) target = body;
      }
      keys.forEach(k => {if (target[k]) url.searchParams.set(k, target[k]);});
    }
    const request = input instanceof Request ? new Request(url.href, input) : url.href;
    const response = await originalFetch(request, init);
    const method = String(init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (response.ok && method === 'PUT' && endpoint !== 'templates') {
      const ack = await response.clone().json().catch(() => null);
      if (ack?.ok === true) {
        const group = {settings:'features',qa:'qa',credentials:'credentials','model-key':'model'}[endpoint];
        if (group) markSaved(group, saveVersion);
        if (endpoint === 'assistant' && typeof init.body === 'string') {
          for (const key of Object.keys(JSON.parse(init.body))) markSaved('assistant:' + ({model_name:'model',allowed_stages:'stage-slider'}[key] || key), saveVersion);
        }
      }
    }
    return response;
  };
})();
