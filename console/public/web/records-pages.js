/* 报价管理 / 订单管理 记录页：统一视觉 + 筛选 + 分页 + 导出 + 详情抽屉。
   只读取 /api/records，写入只走 /api/records/cost 与 /api/records/bind；不改动 Agent 接待与交易授权。 */
(() => {
  'use strict';
  const BUILD = '20261212-0402';
  const money = v => (v === null || v === undefined || v === '') ? '—' : '¥' + Number(v).toFixed(2);
  const cents = v => Number.isSafeInteger(v) ? '¥' + (v / 100).toFixed(2) : '—';
  const dt = v => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); };
  const dateKey = v => { const d = new Date(v); if (Number.isNaN(d.getTime())) return ''; return new Date(d.toLocaleString('en-US', { timeZone: 'Asia/Shanghai' })).toISOString().slice(0, 10); };
  const platformName = p => ({ xianyu: '闲鱼', pinduoduo: '拼多多', taobao: '淘宝' }[p] || '平台待核对');
  const CHANNEL = { WANDA: ['万达', 'wanda'], LIANGPIAO: ['良票', 'liangpiao'] };
  // 已绑定出票单号说明这笔是万达渠道出的票，不再显示“待核对”。
  const channelOf = row => CHANNEL[row.provider] || (row.wanda_order_id ? ['万达', 'wanda'] : ['待核对', 'unknown']);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const btn = (text, cls) => el('button', 'rec-btn' + (cls ? ' ' + cls : ''), text);
  const tag = (text, tone) => el('span', 'rec-tag' + (tone ? ' ' + tone : ''), text);
  const quoteState = (row, now) => {
    const label = String(row.status_label || '');
    const expired = Number.isFinite(Date.parse(row.expires_at)) && Date.parse(row.expires_at) <= now;
    if (String(row.status) === 'cancelled' || String(row.status) === 'EXPIRED' || expired) return ['已失效', 'unk'];
    // 运行时账本里 status 是固定值 RUNTIME，真正的送达状态在 status_label 与 delivered_at 上。
    if (/已送达/.test(label) || row.delivered_at) return ['实际送达', 'ok'];
    if (['failed', 'duplicate'].includes(String(row.status))) return ['未送达', 'warn'];
    if (/未发送|已取消/.test(label)) return ['未送达', 'warn'];
    if (/待发送/.test(label)) return ['待发送', 'warn'];
    return ['核价成功·待送达', 'warn'];
  };
  const orderState = row => {
    // 已关闭/已取消优先：这类订单不需要再绑定报价，也不该显示成“售后核实中”。
    if (row.payment_state === 'CLOSED' || Number(row.platform_status) === 6) return ['交易已关闭', 'unk'];
    if (row.after_sale_pending) return ['售后核实中', 'warn'];
    if (row.payment_state === 'UNPAID') return ['待付款', 'warn'];
    if (row.shipped || row.platform_shipped_observed) return ['已发货', 'ok'];
    if (row.payment_state === 'CONFIRMED') return ['已付款待出票', 'blue'];
    return [row.payment_label || '状态待核对', 'unk'];
  };

  /* ---------- 票面文字解析（只提取影院/影片/场次/座位/取票码） ---------- */
  const TICKET_NOISE = /取票方式|请到影城|请到影院|取票机|下单时间|订单号|共赴银幕之约|和王俊凯|温馨提示|请妥善|退改|不支持|地址|电话|会员|支付|实付|票价|优惠|营业时间|数量|张数/i;
  const TICKET_CINEMA_TAIL = /(?:万达影城|万达广场店|国际影城|电影城|影城|影院)/;
  const TICKET_CINEMA_FULL = /[\u4e00-\u9fa5A-Za-z]{2,20}(?:万达影城|万达广场店|国际影城|电影城|影城)[\u4e00-\u9fa5A-Za-z0-9]{0,14}店|[\u4e00-\u9fa5A-Za-z]{2,20}(?:影城|影院)/;
  const TICKET_HALL = /\d{1,2}号[^\s,，)）(（]{0,10}厅|\d{1,2}号厅|IMAX|RealD|Rea1D|杜比|CINITY|中国巨幕|LED厅/i;
  function parseTicketText(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n')
      .map(line => line.replace(/[　\t]+/g, ' ').replace(/[>＞]+$/, '').trim())
      .filter(Boolean);
    const out = { ticketCode: '', cinema: '', movie: '', show: '', seats: [], hall: '' };
    const joined = lines.join('\n');
    const code = joined.match(/取票码[:：]?\s*([0-9][0-9\s-]{5,})/);
    if (code) out.ticketCode = code[1].replace(/[^0-9]/g, '');
    for (const line of lines) {
      if (TICKET_NOISE.test(line) || /\d+排\d+座/.test(line)) continue;
      if (line.length <= 30 && TICKET_CINEMA_TAIL.test(line) && /店$|影城$|影院$/.test(line)) { out.cinema = line; break; }
    }
    if (!out.cinema) {
      for (const line of lines) {
        if (TICKET_NOISE.test(line) || /\d+排\d+座/.test(line)) continue;
        const hit = line.match(TICKET_CINEMA_FULL);
        if (hit && hit[0].length >= 4) { out.cinema = hit[0]; break; }
      }
    }
    const hall = joined.match(TICKET_HALL);
    if (hall) out.hall = hall[0];
    const timing = lines.filter(line => !TICKET_NOISE.test(line)).join('\n');
    const monthDay = timing.match(/(\d{1,2})月(\d{1,2})日/);
    const fullDate = timing.match(/(\d{4})[/年.-](\d{1,2})[/月.-](\d{1,2})/);
    const anyTime = timing.match(/(\d{1,2})[:：](\d{2})/);
    let date = '';
    if (monthDay) date = `${new Date().getFullYear()}-${String(monthDay[1]).padStart(2, '0')}-${String(monthDay[2]).padStart(2, '0')}`;
    else if (fullDate) date = `${fullDate[1]}-${String(fullDate[2]).padStart(2, '0')}-${String(fullDate[3]).padStart(2, '0')}`;
    const clock = anyTime ? `${String(anyTime[1]).padStart(2, '0')}:${anyTime[2]}` : '';
    out.show = [date, clock, out.hall].filter(Boolean).join(' ').trim();
    const movieLines = lines.filter(line => !(out.cinema && line.includes(out.cinema))
      && !TICKET_NOISE.test(line) && !/\d+排\d+座/.test(line)
      && !/^\d{1,2}月\d{1,2}日/.test(line) && !/^\d{4}[/年.-]\d{1,2}[/月.-]\d{1,2}/.test(line)
      && !/影厅|座位|取票码/.test(line) && line.length <= 40);
    const ranked = movieLines
      .map(line => ({ line, score: (/《[^》]+》/.test(line) ? 3 : 0) + (/演唱会|电影/.test(line) ? 2 : 0) + (/[\u4e00-\u9fa5]{4,}/.test(line) ? 1 : 0) }))
      .sort((a, b) => b.score - a.score || b.line.length - a.line.length);
    if (ranked.length) {
      const best = ranked[0].score > 0 ? ranked[0] : ranked.find(item => /[\u4e00-\u9fa5A-Za-z]{2,}/.test(item.line));
      if (best) out.movie = best.line.trim();
    }
    const seats = new Set();
    for (const seat of joined.matchAll(/(\d{1,3})\s*排\s*(\d{1,3})\s*座/g)) seats.add(`${seat[1]}排${seat[2]}座`);
    out.seats = [...seats];
    return out;
  }

  function initOperations({ apiFetch, toast, initialView, singleView = false, headingText = '交易记录' }) {
    const host = document.getElementById('page-operations');
    if (!host) throw Error('OPERATIONS_HOST_REQUIRED');
    const kindOf = initialView === 'quotes' ? 'quotes' : 'orders';
    let kind = kindOf, data = null, loading = false, visible = true, version = 0;
    let page = 0, tab = '全部', search = '';
    const filters = { platform: '', shop: '', source: '', from: '', to: '' };
    const pageSize = 20;
    const call = (path, options) => apiFetch(path, options);
    /* 统一读取：agentWeb.call 返回的是 Response，必须解析并处理业务错误。 */
    const readJson = async response => {
      if (response && typeof response.json === 'function') {
        let body = null;
        try { body = await response.json(); } catch { throw Error('接口返回了非 JSON 内容，请刷新重试'); }
        if (!response.ok || body?.ok === false) {
          throw Error(body?.problems?.join('；') || body?.message || body?.error || `读取失败（HTTP ${response.status}）`);
        }
        return body;
      }
      return response;
    };

    const wrap = el('div', 'rec');
    const head = el('div', 'rec-head');
    const titleBox = el('div');
    const kicker = el('p', 'rec-kicker', 'TICKET OPERATIONS');
    const h1 = el('h1', '', headingText);
    const sub = el('p', 'rec-sub', '');
    titleBox.append(kicker, h1, sub);
    const actions = el('div', 'rec-actions');
    const refreshBtn = btn('↻ 刷新'), exportBtn = btn('导出筛选结果', 'primary');
    const matchBtn = btn('自动匹配出票订单');
    actions.append(refreshBtn, matchBtn, exportBtn);
    head.append(titleBox, actions);

    const metrics = el('div', 'rec-metrics');
    const note = el('p', 'rec-note', '');
    const panel = el('section', 'rec-panel');
    const filterBar = el('div', 'rec-filters');
    const tabsBar = el('div', 'rec-tabs');
    const tableWrap = el('div', 'rec-tablewrap');
    const table = el('table', 'rec-table');
    const thead = el('thead'), tbody = el('tbody');
    table.append(thead, tbody); tableWrap.append(table);
    const foot = el('div', 'rec-foot');
    const counted = el('span', 'rec-count', '0 条记录');
    const pager = el('div', 'rec-pager');
    const prev = btn('上一页'), next = btn('下一页');
    pager.append(prev, next); foot.append(counted, pager);
    panel.append(filterBar, tabsBar, tableWrap, foot);
    wrap.append(head, metrics, note, panel);
    host.replaceChildren(wrap);

    /* ---------- 筛选控件 ---------- */
    const fPlatform = el('select'), fShop = el('select'), fSource = el('select');
    const fFrom = el('input'), fTo = el('input'), fSearch = el('input');
    fFrom.type = 'date'; fTo.type = 'date'; fSearch.type = 'search';
    fSearch.placeholder = '订单号 / 买家 / 影片 / 影院';
    const quick = el('div', 'rec-quick');
    const quickButtons = [['今天', 1], ['近7天', 7], ['近30天', 30]].map(([label, days]) => {
      const b = el('button', 'rec-quick-btn', label); b.type = 'button';
      b.onclick = () => {
          const today = dateKey(new Date());
          const from = new Date(today + 'T00:00:00+08:00'); from.setDate(from.getDate() - days + 1);
          fFrom.value = dateKey(from); fTo.value = today;
        filters.from = fFrom.value; filters.to = fTo.value;
        quickButtons.forEach(x => x.classList.toggle('on', x === b));
        page = 0; render();
      };
      quick.append(b); return b;
    });
    const resetBtn = btn('重置');
    const field = (label, control) => { const box = el('label', 'rec-field'); box.append(el('span', '', label), control); return box; };
    filterBar.append(
      field('销售平台', fPlatform), field('店铺', fShop), field('出票渠道', fSource),
      field(kind === 'orders' ? '下单日期' : '报价日期', (() => { const d = el('div', 'rec-daterange'); d.append(fFrom, el('span', '', '—'), fTo); return d; })()),
      field('快捷日期', quick), field('搜索', fSearch), resetBtn,
    );

    const setOptions = (select, items, placeholder) => {
      const current = select.value; select.replaceChildren();
      const none = el('option', '', placeholder); none.value = ''; select.append(none);
      for (const [value, label] of items) { const o = el('option', '', label); o.value = value; select.append(o); }
      if ([...select.options].some(o => o.value === current)) select.value = current;
    };
    const applyFilters = () => {
      filters.platform = fPlatform.value; filters.shop = fShop.value; filters.source = fSource.value;
      filters.from = fFrom.value; filters.to = fTo.value; search = fSearch.value.trim().toLowerCase();
      page = 0; render();
    };
    [fPlatform, fShop, fSource, fFrom, fTo].forEach(control => control.addEventListener('change', applyFilters));
    fSearch.addEventListener('input', applyFilters);
    resetBtn.onclick = () => {
      fPlatform.value = ''; fShop.value = ''; fSource.value = ''; fFrom.value = ''; fTo.value = '';
      fSearch.value = ''; quickButtons.forEach(b => b.classList.remove('on'));
      filters.platform = filters.shop = filters.source = filters.from = filters.to = ''; search = '';
      tab = '全部'; page = 0; render();
    };
    refreshBtn.onclick = () => load();
    matchBtn.onclick = () => autoMatch();
    prev.onclick = () => { page = Math.max(0, page - 1); render(); };
    next.onclick = () => { page += 1; render(); };
    exportBtn.onclick = () => exportCsv();

    /* ---------- 数据 ---------- */
    async function load() {
      if (loading) return null;
      loading = true; render();
      const mine = ++version;
      try {
        const result = await readJson(await call(kind === 'orders' ? 'records?view=orders' : 'records?view=quotes'));
        if (mine !== version) return data;
        data = result || null;
        fillFilterOptions();
        if (data?.scope) sub.textContent = `当前店铺 · ${platformName(data.scope.platform)} · ${data.scope.shop_id || ''} · 读取于 ${dt(data.updated_at)}`;
      } catch (error) {
        toast?.(error.message || '记录读取失败');
        data = null;
      } finally {
        if (mine === version) { loading = false; render(); }
      }
      return data;
    }
    function fillFilterOptions() {
      const orders = data?.orders || [], quotes = data?.quotes || [];
      const rows = [...orders, ...quotes];
      const platforms = [...new Set(rows.map(r => r.platform).filter(Boolean))].map(p => [p, platformName(p)]);
      const shops = [...new Set(rows.map(r => String(r.shop_id || '')).filter(Boolean))].map(s => [s, `${s}`]);
      setOptions(fPlatform, platforms, '全部平台');
      setOptions(fShop, shops, '全部店铺');
      setOptions(fSource, [['WANDA', '万达'], ['LIANGPIAO', '良票'], ['UNKNOWN', '待核对']], '全部渠道');
      fPlatform.value = filters.platform; fShop.value = filters.shop; fSource.value = filters.source;
      fFrom.value = filters.from; fTo.value = filters.to; fSearch.value = search;
    }
    const channelMatch = row => {
      if (!filters.source) return true;
      if (filters.source === 'UNKNOWN') return !CHANNEL[row.provider];
      return row.provider === filters.source;
    };
    const inRange = row => {
      const key = dateKey(row.created_at);
      if (filters.from && key < filters.from) return false;
      if (filters.to && key > filters.to) return false;
      return true;
    };
    const searchMatch = row => {
      if (!search) return true;
      return [row.buyer_name, row.buyer_id, row.movie, row.cinema, row.show, row.platform_order_id, row.order_id, row.quote_id,
        ...(row.seats || []), row.pricing_rule_id].join(' ').toLowerCase().includes(search);
    };
    const baseMatch = row => (!filters.platform || row.platform === filters.platform)
      && (!filters.shop || String(row.shop_id) === filters.shop) && channelMatch(row) && inRange(row) && searchMatch(row);

    const ordersOf = () => data?.orders || [];
    const quotesOf = () => data?.quotes || [];
    /* 已关闭/已取消的订单不再需要绑定报价或补成本。 */
    const closedOrder = row => row?.payment_state === 'CLOSED' || Number(row?.platform_status) === 6;
    const now = Date.now();
    const quoteOrder = new Map();
    for (const order of ordersOf()) if (order.quote_id) quoteOrder.set(order.quote_id, order);
    const tabDefs = () => kind === 'orders'
      ? ['全部', '待付款', '已付款', '已发货', '已完成', '待绑定', '缺成本', '已关闭']
      : ['全部', '实际送达', '核价成功', '未送达', '已失效', '已关联', '未关联'];
    const tabMatch = row => {
      if (tab === '全部') return true;
      if (kind === 'orders') {
        const state = orderState(row)[0];
        if (tab === '已关闭') return closedOrder(row);
        if (tab === '待绑定') return !row.quote_bound && !closedOrder(row);
        if (tab === '缺成本') return !Number.isSafeInteger((row.cost || {}).cost_cents) && !closedOrder(row);
        if (tab === '已完成') return state === '已发货' || /完成|关闭/.test(row.state_label || '');
        return state === tab;
      }
      const [state] = quoteState(row, now);
      if (tab === '已关联') return quoteOrder.has(row.quote_id);
      if (tab === '未关联') return !quoteOrder.has(row.quote_id);
      if (tab === '实际送达') return state === '实际送达';
      if (tab === '核价成功') return state.startsWith('核价成功');
      return state === tab;
    };
    const rows = () => (kind === 'orders' ? ordersOf() : quotesOf()).filter(r => baseMatch(r) && tabMatch(r));

    /* ---------- 渲染 ---------- */
    function renderMetrics() {
      // 指标跟随筛选（平台/店铺/渠道/日期/搜索），不再是全量历史。
      const filteredActive = !!(filters.platform || filters.shop || filters.source || filters.from || filters.to || search);
      const orders = (kind === 'orders' ? ordersOf() : []).filter(baseMatch);
      const quotes = (kind === 'quotes' ? quotesOf() : []).filter(baseMatch);
      const scopeHint = filteredActive ? '当前筛选' : '全部历史';
      metrics.replaceChildren();
      const card = (label, value, hint, tone) => {
        const box = el('div', 'rec-metric' + (tone ? ' ' + tone : ''));
        box.append(el('p', 'rec-metric-label', label), el('strong', '', value), el('small', '', hint));
        metrics.append(box);
      };
      if (kind === 'orders') {
        const bound = orders.filter(o => o.quote_bound).length;
        const unbound = orders.filter(o => !o.quote_bound && !closedOrder(o));
        const withCost = orders.filter(o => Number.isSafeInteger((o.cost || {}).cost_cents)).length;
        // 金额汇总：以「实际收到的钱 − 已知成本」现算，未收款/未核成本的不计入利润。
        let revenue = 0, revenueCount = 0, costTotal = 0, profitTotal = 0, profitCount = 0, feeTotal = 0;
        for (const row of orders) {
          const cost = Number.isSafeInteger((row.cost || {}).cost_cents) ? row.cost.cost_cents : null;
          const sale = Number(row.offline_paid_cents) > 0 ? Number(row.offline_paid_cents)
            : Number(row.platform_paid_yuan) > 0 ? Math.round(Number(row.platform_paid_yuan) * 100)
              : Number(row.paid_yuan) > 0 ? Math.round(Number(row.paid_yuan) * 100) : null;
          const offlineSale = Number(row.offline_paid_cents) > 0;
          const fee = Number.isSafeInteger((row.cost || {}).fee_cents) ? row.cost.fee_cents
            : sale !== null && row.platform === 'xianyu' && !offlineSale ? Math.round(sale * 0.016) : 0;
          if (sale !== null) { revenue += sale; revenueCount += 1; feeTotal += fee; }
          if (cost !== null) costTotal += cost;
          if (sale !== null && cost !== null) { profitTotal += sale - cost - fee; profitCount += 1; }
        }
        const yuan = cents => '¥' + (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const marginPct = revenue > 0 ? (profitTotal / revenue * 100).toFixed(1) + '%' : '—';
        card('订单总数', data ? orders.length : '—', scopeHint === '当前筛选' ? '当前筛选内订单' : '全部历史订单');
        card('已收款', data ? yuan(revenue) : '—', `${revenueCount} 单已收款（含线下）`, 'blue');
        card('总成本', data ? yuan(costTotal) : '—', `${withCost} 单有成本 · ${orders.length - withCost} 单待补录`);
        card('总利润', data ? yuan(profitTotal) : '—', `毛利率 ${marginPct} · 已扣手续费 ${yuan(feeTotal)}`, profitTotal < 0 ? 'red' : 'green');
        card('已绑定报价', data ? bound : '—', orders.length ? ((bound / orders.length) * 100).toFixed(1) + '% 已关联' : '', 'blue');
        card('待绑定报价', data ? unbound.length : '—', '可核对候选见行内详情', 'amber');
      } else {
        const delivered = quotes.filter(q => quoteState(q, now)[0] === '实际送达').length;
        const expired = quotes.filter(q => quoteState(q, now)[0] === '已失效').length;
        const wanda = quotes.filter(q => q.provider === 'WANDA').length;
        const liang = quotes.filter(q => q.provider === 'LIANGPIAO').length;
        const linked = quotes.filter(q => quoteOrder.has(q.quote_id)).length;
        card('报价总数', data ? quotes.length : '—', scopeHint === '当前筛选' ? '当前筛选内报价' : '全部历史报价');
        card('已关联订单', data ? linked : '—', '按订单数统计', 'blue');
        card('万达报价', data ? wanda : '—', '按供应渠道统计');
        card('良票报价', data ? liang : '—', '按供应渠道统计');
        card('未送达 / 已失效', data ? `${quotes.length - delivered} / ${expired}` : '—', '送达状态见列表', 'amber');
      }
    }
    function renderTabs() {
      tabsBar.replaceChildren();
      const tails = tabDefs();
      for (const name of tails) {
        const b = el('button', 'rec-tab' + (name === tab ? ' on' : ''), name);
        b.type = 'button';
        if (name === '待绑定' && kind === 'orders' && data) {
          const n = ordersOf().filter(baseMatch).filter(o => !o.quote_bound && !closedOrder(o)).length;
          if (n) b.append(el('small', '', String(n)));
        }
        if (name === '缺成本' && kind === 'orders' && data) {
          const n = ordersOf().filter(baseMatch).filter(o => !Number.isSafeInteger((o.cost || {}).cost_cents) && !closedOrder(o)).length;
          if (n) b.append(el('small', '', String(n)));
        }
        b.onclick = () => { tab = name; page = 0; render(); };
        tabsBar.append(b);
      }
    }
    function cellLine(title, subText) {
      const box = el('div', 'rec-stack');
      box.append(el('strong', 'rec-ellipsis', title || '待核对'), el('span', 'rec-muted rec-ellipsis', subText || ''));
      return box;
    }
    /* ---------- 自动匹配出票系统订单：影院 + 座位一致才绑定，且必须唯一 ---------- */
    const norm = value => String(value || '').replace(/[\s·（）()\-—]/g, '').toLowerCase();
    const seatSet = value => {
      const list = Array.isArray(value) ? value : String(value || '').split(/[、,，\s]+/);
      return [...new Set(list.map(norm).filter(Boolean))].sort().join('|');
    };
    async function autoMatch() {
      matchBtn.disabled = true;
      try {
        const payload = await readJson(await call('ticket-orders?pages=3'));
        if (payload?.error) {
          const keys = Array.isArray(payload.keys) ? payload.keys.slice(0, 10).join(',') : '';
          flash(payload.error + (keys ? '（顶层字段：' + keys + '）' : ''));
          return;
        }
        const ticketOrders = Array.isArray(payload?.orders) ? payload.orders : [];
        if (!ticketOrders.length) { flash('出票系统没有返回订单'); return; }
        const first = ticketOrders[0] || {};
        const ticketId = o => String(o.order_id || o.orderId || o.id || o.wanda_order_id || '');
        const ticketCinema = o => o.cinema_name || o.cinema || o.cinemaName || o.store_name || '';
        const ticketSeats = o => o.seats || o.seat_names || o.seatNames || o.seat_name || '';
        if (!ticketId(first) || !ticketCinema(first)) {
          const keys = (Array.isArray(payload.sample_keys) ? payload.sample_keys : Object.keys(first)).slice(0, 12).join(',');
          flash('出票系统字段无法识别（样例字段：' + keys + '）');
          return;
        }
        const index = new Map();
        for (const item of ticketOrders) {
          const key = norm(ticketCinema(item)) + '#' + seatSet(ticketSeats(item));
          index.set(key, (index.get(key) || []).concat(item));
        }
        // 已有成本（手填或出票系统）、已有线下收款、已绑定的订单一律跳过，绝不覆盖人工录入。
        const unbound = ordersOf().filter(o => !o.quote_bound
          && !Number.isSafeInteger((o.cost || {}).cost_cents)
          && !(Number(o.offline_paid_cents) > 0)
          && o.cinema && (o.seats || []).length);
        const matched = [], ambiguous = [], missing = [];
        for (const order of unbound) {
          const hits = index.get(norm(order.cinema) + '#' + seatSet(order.seats)) || [];
          const usable = hits.filter(h => !String(h.status || '').includes('已退'));
          if (usable.length === 1) matched.push({ order, ticket: usable[0] });
          else if (usable.length > 1) ambiguous.push({ order, hits: usable.length });
          else missing.push(order);
        }
        if (!matched.length) {
          flash(`没有可自动匹配的：多候选 ${ambiguous.length}，无匹配 ${missing.length}`);
          return;
        }
        let done = 0, failed = 0;
        for (const { order, ticket } of matched) {
          try {
            await readJson(await call('records/bind', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ order_id: order.order_id, wanda_order_id: ticketId(ticket) }),
            }));
            done += 1;
          } catch { failed += 1; }
        }
        await load();
        flash(`已自动绑定 ${done} 单${failed ? `，失败 ${failed}` : ''}；多候选 ${ambiguous.length}，无匹配 ${missing.length}`);
      } catch (error) {
        flash('自动匹配失败：' + (error.message || '未知错误'));
      } finally { matchBtn.disabled = false; }
    }

    /* 1 秒浮窗提示：不占列表位置，自动消失 */
    let flashTimer = null, flashNode = null;
    function flash(message) {
      if (!message) return;
      if (!flashNode) {
        flashNode = document.createElement('div');
        flashNode.className = 'rec-flash';
        flashNode.setAttribute('role', 'status');
        document.body.append(flashNode);
      }
      flashNode.textContent = message;
      flashNode.classList.add('on');
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => { flashNode.classList.remove('on'); }, 1000);
    }

    /* 可点击复制：影院/影片/场次/座位都能一键复制 */
    function copyable(node, value) {
      if (!value) return node;
      node.classList.add('rec-copy');
      node.title = '点击复制：' + value;
      node.onclick = async event => {
        event.stopPropagation();
        try {
          await navigator.clipboard.writeText(String(value));
          flash('已复制：' + value);
        } catch {
          flash('复制失败，请手动选中复制');
        }
      };
      return node;
    }
    function filmCell(row) {
      const box = el('div', 'rec-stack');
      box.append(
        copyable(el('strong', 'rec-ellipsis', row.movie || '影片待核对'), row.movie),
        copyable(el('span', 'rec-muted rec-ellipsis', row.cinema || '影院待核对'), row.cinema),
        copyable(el('span', 'rec-muted rec-ellipsis', row.show || '场次待核对'), row.show),
      );
      return box;
    }
    function buyerCell(row) {
      const box = el('div', 'rec-buyer');
      box.append(el('span', 'rec-avatar', row.buyer_name ? [...String(row.buyer_name)][0] : '买'));
      const copy = el('div', 'rec-stack');
      copy.append(el('strong', 'rec-ellipsis', row.buyer_name || `买家 ${row.buyer_id || ''}`));
      const id = kind === 'orders' ? (row.platform_order_id || row.order_id) : row.quote_id;
      copy.append(copyable(el('span', 'rec-muted rec-ellipsis', String(id || '')), id));
      copy.append(el('span', 'rec-muted', row.created_at ? dt(row.created_at) : '下单时间待核实'));
      box.append(copy);
      return box;
    }
    function moneyCell(row) {
      const box = el('div', 'rec-stack');
      if (kind === 'orders') {
        box.append(el('strong', 'rec-money', money(row.amount_yuan)));
        box.append(el('span', 'rec-muted', row.platform_paid_yuan == null ? '平台实付待核对' : '平台实付 ' + money(row.platform_paid_yuan)));
      } else {
        box.append(el('strong', 'rec-money', money(row.total_sell_yuan)));
        box.append(el('span', 'rec-muted', Number.isFinite(row.unit_sell_yuan) ? money(row.unit_sell_yuan) + ' / 张' : '按总价结算'));
      }
      return box;
    }
    function costCell(row) {
      const cost = row.cost || {}, box = el('div', 'rec-stack');
      const costText = Number.isSafeInteger(cost.cost_cents) ? (cost.estimated ? '估算 ' : '') + cents(cost.cost_cents) : '成本待补录';
      box.append(el('strong', '', costText));
      // 利润 = 实收 − 成本 − 平台手续费（仅闲鱼平台成交收 1.6%；线下收款/已关闭订单不计）。
      const offlineSale = Number(row.offline_paid_cents) > 0;
      const saleCents = offlineSale ? Number(row.offline_paid_cents)
        : Number(row.platform_paid_yuan) > 0 ? Math.round(Number(row.platform_paid_yuan) * 100)
          : Number(row.paid_yuan) > 0 ? Math.round(Number(row.paid_yuan) * 100) : null;
      const feeCents = Number.isSafeInteger(cost.fee_cents) ? cost.fee_cents
        : saleCents !== null && row.platform === 'xianyu' && !offlineSale ? Math.round(saleCents * 0.016) : 0;
      const profitCents = saleCents === null || !Number.isSafeInteger(cost.cost_cents)
        ? null : saleCents - cost.cost_cents - feeCents;
      const profit = profitCents === null ? '利润待核算'
        : (cost.profit_estimated ? '预估利润 ' : '利润 ') + cents(profitCents);
      box.append(el('span', 'rec-muted' + (profitCents > 0 ? ' rec-positive' : profitCents < 0 ? ' rec-negative' : ''), profit));
      if (feeCents > 0) box.append(el('span', 'rec-muted', '已扣手续费 ' + cents(feeCents)));
      return box;
    }
    function recordRow(row) {
      const tr = el('tr');
      tr.append(el('td'), el('td'), el('td'), el('td'), el('td'), el('td'), el('td'), el('td'), el('td'));
      const cells = [...tr.children];
      if (kind === 'orders') {
        cells[0].append(buyerCell(row));
        const [pname] = channelOf(row);
        cells[1].append(cellLine(platformName(row.platform), String(row.shop_id || '')));
        cells[2].append(tag(pname, pname === '万达' ? 'wanda' : pname === '良票' ? 'liangpiao' : 'unknown'));
        cells[3].append(filmCell(row));
        cells[4].append(copyable(el('span', '', row.seats?.length ? row.seats.join('、') : '座位待核对'), row.seats?.length ? row.seats.join('、') : ''));
        cells[4].append(el('span', 'rec-muted', Number.isInteger(row.ticket_count) && row.ticket_count > 0 ? row.ticket_count + ' 张' : '张数待核对'));
        cells[5].append(moneyCell(row));
        cells[6].append(costCell(row));
        const [state, tone] = orderState(row);
        cells[7].append(tag(state, tone));
        if (row.after_sale_pending) cells[7].append(el('span', 'rec-muted', '售后待处理'));
        cells[8].append(tag(row.quote_bound ? '已绑定' : '待绑定', row.quote_bound ? 'ok' : 'amber'));
        cells[9] = el('td'); cells[9].append(el('span', 'rec-muted', row.created_at ? dt(row.created_at) : '下单时间待核实'));
        cells[10] = el('td');
        const ops = el('div', 'rec-ops');
        const detail = btn('详情', 'link'); detail.onclick = () => openDetail(row, 'order'); ops.append(detail);
        if (!row.quote_bound) { const bind = btn('绑定报价', 'link'); bind.onclick = () => openBind(row); ops.append(bind); }
        const costBtn = btn('编辑成本', 'link'); costBtn.disabled = !row.order_id; costBtn.onclick = () => openCost(row); ops.append(costBtn);
        cells[10].append(ops);
        // 用真实列数替换占位
        tr.replaceChildren(...cells.slice(0, 11));
      } else {
        const [state, tone] = quoteState(row, Date.now());
        cells[0].append(buyerCell(row));
        cells[1].append(cellLine(platformName(row.platform), String(row.shop_id || '')));
        const [pname] = channelOf(row);
        cells[2].append(tag(pname, pname === '万达' ? 'wanda' : pname === '良票' ? 'liangpiao' : 'unknown'));
        cells[3].append(filmCell(row));
        cells[4].append(copyable(el('span', '', row.seats?.length ? row.seats.join('、') : '座位待核对'), row.seats?.length ? row.seats.join('、') : ''));
        cells[4].append(el('span', 'rec-muted', Number.isInteger(row.ticket_count) && row.ticket_count > 0 ? row.ticket_count + ' 张' : '张数待核对'));
        cells[5].append(moneyCell(row));
        cells[6].append(tag(state, tone));
        if (row.pricing_warning) cells[6].append(el('span', 'rec-muted', row.pricing_warning));
        const linkedOrder = quoteOrder.get(row.quote_id);
        cells[7].append(tag(linkedOrder ? '已关联订单' : '未关联', linkedOrder ? 'ok' : 'amber'));
        cells[9] = el('td'); cells[9].append(el('span', 'rec-muted', row.created_at ? dt(row.created_at) : '下单时间待核实'));
        cells[10] = el('td');
        const ops = el('div', 'rec-ops');
        const detail = btn('详情', 'link'); detail.onclick = () => openDetail(row, 'quote'); ops.append(detail);
        cells[10].append(ops);
        tr.replaceChildren(...cells.slice(0, 11));
      }
      return tr;
    }
    function renderTable() {
      const list = rows();
      const maxPage = Math.max(0, Math.ceil(list.length / pageSize) - 1);
      page = Math.min(page, maxPage);
      const headRow = el('tr');
      const heads = kind === 'orders'
        ? ['订单号 / 买家', '平台 / 店铺', '渠道', '影片 / 场次', '座位 / 张数', '成交金额', '成本 / 利润', '订单状态', '报价关联', '下单时间', '操作']
        : ['报价编号 / 买家', '平台 / 店铺', '渠道', '影片 / 场次', '座位 / 张数', '单价 / 总价', '核价与送达', '关联订单', '报价时间', '操作'];
      for (const name of heads) headRow.append(el('th', '', name));
      thead.replaceChildren(headRow);
      tbody.replaceChildren();
      const slice = list.slice(page * pageSize, page * pageSize + pageSize);
      if (!slice.length) {
        const tr = el('tr'), td = el('td', 'rec-empty');
        td.colSpan = heads.length;
        td.append(el('strong', '', loading ? '正在读取记录…' : data ? '没有符合条件的记录' : '等待连接记录源'),
          el('span', '', data ? '可以调整筛选条件或清空搜索词。' : '这里只展示服务端真实记录，不生成示例数据。'));
        tr.append(td); tbody.append(tr);
      } else {
        for (const row of slice) {
          const tr = recordRow(row);
          if (kind === 'quotes') tr.removeChild(tr.children[8]);
          tbody.append(tr);
        }
      }
      counted.textContent = list.length ? `共 ${list.length} 条 · 第 ${page + 1} / ${maxPage + 1} 页` : '0 条记录';
      prev.disabled = loading || page === 0; next.disabled = loading || page >= maxPage;
    }
    function render() {
      h1.textContent = kind === 'orders' ? '订单管理' : '报价管理';
      sub.textContent = sub.textContent || (kind === 'orders' ? '查看订单、关联报价、补录成本与核对利润' : '查询历史核价、座位方案及报价送达情况');
      note.textContent = kind === 'orders'
        ? '未知成本显示“成本待补录”，不按 0 元计算利润；未绑定报价的订单可人工选择候选或补录购票信息。'
        : '报价与实际订单分开管理；供应渠道与销售平台独立筛选，无法核实的渠道标为待核对。';
      renderMetrics(); renderTabs(); renderTable();
    }

    /* ---------- 导出 ---------- */
    function exportCsv() {
      const list = rows();
      const head = kind === 'orders'
        ? ['订单号', '买家', '买家ID', '平台', '店铺', '渠道', '影片', '影院', '场次', '座位', '张数', '成交金额', '平台实付', '成本', '利润', '订单状态', '报价关联', '下单时间']
        : ['报价编号', '买家', '买家ID', '平台', '店铺', '渠道', '影片', '影院', '场次', '座位', '张数', '总价', '核价与送达', '关联订单', '报价时间'];
      const line = row => {
        const c = row.cost || {};
        const [pname] = channelOf(row);
        if (kind === 'orders') {
          const linked = row.quote_bound ? '已绑定' : '待绑定';
          return [row.platform_order_id || row.order_id, row.buyer_name || '', row.buyer_id || '', platformName(row.platform), row.shop_id || '', pname,
            row.movie || '', row.cinema || '', row.show || '', (row.seats || []).join('、'), row.ticket_count ?? '',
            money(row.amount_yuan), money(row.platform_paid_yuan), Number.isSafeInteger(c.cost_cents) ? (c.cost_cents / 100).toFixed(2) : '待补录',
            Number.isSafeInteger(c.profit_cents) ? (c.profit_cents / 100).toFixed(2) : '待核算', orderState(row)[0], linked, dt(row.created_at)];
        }
        const linkedOrder = quoteOrder.get(row.quote_id);
        return [row.quote_id, row.buyer_name || '', row.buyer_id || '', platformName(row.platform), row.shop_id || '', pname,
          row.movie || '', row.cinema || '', row.show || '', (row.seats || []).join('、'), row.ticket_count ?? '',
          money(row.total_sell_yuan), quoteState(row, Date.now())[0], linkedOrder ? '已关联' : '未关联', dt(row.created_at)];
      };
      const cell = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
      const csv = '\ufeff' + [head.join(','), ...list.map(row => line(row).map(cell).join(','))].join('\n');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      link.download = (kind === 'orders' ? '订单管理-' : '报价管理-') + new Date().toISOString().slice(0, 10) + '.csv';
      link.click(); URL.revokeObjectURL(link.href);
      flash(`已导出 ${list.length} 条`);
    }

    /* ---------- 抽屉：详情 / 成本 / 绑定 ---------- */
    let drawer = null;
    function ensureDrawer() {
      if (drawer) return drawer;
      drawer = el('dialog', 'rec-drawer');
      const bar = el('div', 'rec-drawer-bar');
      const title = el('h2', '', '记录详情'); const close = btn('关闭');
      bar.append(title, close);
      const bodyEl = el('div', 'rec-drawer-body');
      drawer.append(bar, bodyEl);
      close.onclick = () => drawer.close();
      drawer.addEventListener('click', e => { if (e.target === drawer) drawer.close(); });
      document.body.append(drawer);
      return drawer;
    }
    const kv = (host, label, value) => {
      const row = el('div', 'rec-kv');
      row.append(el('span', '', label), el('strong', '', value == null || value === '' ? '—' : String(value)));
      host.append(row);
    };
    function openDetail(row, type) {
      const d = ensureDrawer();
      const body_ = d.querySelector('.rec-drawer-body');
      d.querySelector('h2').textContent = type === 'order' ? '订单详情' : '报价详情';
      body_.replaceChildren();
      const [pname] = channelOf(row);
      const facts = el('div', 'rec-kv-grid');
      if (type === 'order') {
        kv(facts, '平台订单号', row.platform_order_id || row.order_id);
        kv(facts, '买家', `${row.buyer_name || '昵称未返回'}（${row.buyer_id || '—'}）`);
        kv(facts, '销售平台 / 店铺', `${platformName(row.platform)} / ${row.shop_id || '—'}`);
        kv(facts, '出票渠道', pname);
        kv(facts, '影片 / 影院', `${row.movie || '待核对'} / ${row.cinema || '待核对'}`);
        kv(facts, '场次 / 座位', `${row.show || '待核对'} / ${(row.seats || []).join('、') || '待核对'}`);
        kv(facts, '张数', row.ticket_count ?? '待核对');
        kv(facts, '成交金额 / 平台实付', `${money(row.amount_yuan)} / ${money(row.platform_paid_yuan)}`);
        kv(facts, '成本 / 利润', Number.isSafeInteger((row.cost || {}).cost_cents)
          ? `${cents(row.cost.cost_cents)} / ${Number.isSafeInteger(row.cost.profit_cents) ? cents(row.cost.profit_cents) : '待核算'}`
          : '成本待补录');
        if (Number.isSafeInteger(row.cost?.fee_cents) && row.cost.fee_cents > 0) {
          kv(facts, '平台手续费（闲鱼 1.6%）', cents(row.cost.fee_cents));
        }
        kv(facts, '订单状态', orderState(row)[0]);
        kv(facts, '报价关联', row.quote_bound ? `已绑定 ${row.quote_id || ''}` : '待绑定');
        kv(facts, '下单 / 最近查询', `${dt(row.created_at)} / ${dt(row.updated_at)}`);
        if (row.binding_note) kv(facts, '绑定备注', row.binding_note);
      } else {
        kv(facts, '报价编号', row.quote_id);
        kv(facts, '原始方案号', row.source_offer_id || '—');
        kv(facts, '买家', `${row.buyer_name || '昵称未返回'}（${row.buyer_id || '—'}）`);
        kv(facts, '销售平台 / 店铺', `${platformName(row.platform)} / ${row.shop_id || '—'}`);
        kv(facts, '出票渠道', pname);
        kv(facts, '影片 / 影院', `${row.movie || '待核对'} / ${row.cinema || '待核对'}`);
        kv(facts, '场次 / 座位', `${row.show || '待核对'} / ${(row.seats || []).join('、') || '待核对'}`);
        kv(facts, '单价 / 总价', `${money(row.unit_sell_yuan)} / ${money(row.total_sell_yuan)}`);
        kv(facts, '核价与送达', quoteState(row, Date.now())[0]);
        kv(facts, '关联订单', quoteOrder.get(row.quote_id)?.platform_order_id || '未关联');
        kv(facts, '报价时间 / 截止', `${dt(row.created_at)} / ${dt(row.expires_at)}`);
        if (row.pricing_warning) kv(facts, '报价提示', row.pricing_warning);
      }
      body_.append(facts);
      if (type === 'order') {
        const ops = el('div', 'rec-drawer-ops');
        const refreshBtn = btn('刷新平台状态');
        refreshBtn.onclick = async () => {
          refreshBtn.disabled = true;
          try {
            await readJson(await call('records/refresh', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ order_id: row.order_id, platform_order_id: row.platform_order_id || '' }),
            }));
            d.close(); flash('已刷新平台状态'); await load();
          } catch (e) {
            flash('刷新失败：' + (e.message || '未知错误'));
          } finally { refreshBtn.disabled = false; }
        };
        const costBtn = btn('编辑成本', 'primary'); costBtn.onclick = () => openCost(row);
        const bindBtn = btn('绑定报价 / 补录'); bindBtn.onclick = () => openBind(row);
        ops.append(refreshBtn, costBtn, bindBtn); body_.append(ops);
      }
      d.showModal();
    }

    function openCost(row) {
      const d = ensureDrawer();
      const body_ = d.querySelector('.rec-drawer-body');
      d.querySelector('h2').textContent = '维护订单成本';
      body_.replaceChildren();
      const scope = el('div', 'rec-kv-grid');
      kv(scope, '订单', row.platform_order_id || row.order_id);
      kv(scope, '成交金额', money(row.amount_yuan));
      const current = row.cost || {};
      kv(scope, '当前成本', Number.isSafeInteger(current.cost_cents) ? cents(current.cost_cents) : '待补录');
      if (row.wanda_order_id) kv(scope, '已关联出票订单', row.wanda_order_id);

      /* 出票系统订单号：填单号后可关联并自动取成本 */
      const wandaBox = el('div', 'rec-wanda');
      wandaBox.append(el('h3', '', '关联出票系统订单（自动取成本）'));
      const wandaLabel = el('label', 'rec-field');
      const wandaInput = el('input');
      wandaInput.type = 'text'; wandaInput.inputMode = 'numeric'; wandaInput.placeholder = '万达订单号，如 1506845488';
      wandaInput.value = row.wanda_order_id || '';
      wandaLabel.append(el('span', '', '出票系统订单号'), wandaInput);
      const pull = btn('关联并取成本');
      const unbind = btn('解除关联');
      unbind.type = 'button';
      unbind.onclick = async () => {
        wandaError.hidden = true;
        pull.disabled = true; unbind.disabled = true;
        try {
          await readJson(await call('records/bind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_id: row.order_id, clear_wanda: true }) }));
          d.close(); flash('已解除出票单号关联'); await load();
        } catch (e) {
          wandaError.textContent = e.message || '解除失败'; wandaError.hidden = false;
        } finally { pull.disabled = false; unbind.disabled = false; }
      };
      const wandaError = el('p', 'rec-error'); wandaError.hidden = true;
      wandaBox.append(wandaLabel, pull, unbind, wandaError,
        el('p', 'rec-muted', '填写后点「关联并取成本」：系统会把该出票订单绑定到本单，并从出票系统读取实际成本与扣款；读取成功后成本列会自动更新。'));
      pull.onclick = async () => {
        wandaError.hidden = true;
        const wanda = String(wandaInput.value || '').trim();
        if (!/^\d{1,40}$/.test(wanda)) { wandaError.textContent = '请填写纯数字的万达订单号'; wandaError.hidden = false; return; }
        pull.disabled = true;
        try {
          await readJson(await call('records/bind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_id: row.order_id, wanda_order_id: wanda }) }));
          d.close(); flash('已关联出票订单，正在读取成本'); await load();
        } catch (e) {
          wandaError.textContent = e.message || '关联失败'; wandaError.hidden = false;
        } finally { pull.disabled = false; }
      };

      const form = el('form', 'rec-form');
      const valueWrap = el('label', 'rec-field');
      const value = el('input'); value.type = 'text'; value.inputMode = 'decimal'; value.placeholder = '留空＝使用出票系统的实际成本';
      if (Number.isSafeInteger(current.cost_cents)) value.value = (current.cost_cents / 100).toFixed(2);
      valueWrap.append(el('span', '', '整单总成本（元）'), value);
      const hint = el('p', 'rec-muted', '留空＝用出票系统的实际成本；填数字＝手填，覆盖自动成本。清空并保存即恢复自动。');

      /* 线下收款：买家微信/转账付给店家，平台看不到 */
      const offlineWrap = el('div', 'rec-offline');
      offlineWrap.append(el('h3', '', '线下收款（微信 / 转账）'));
      const offlineLabel = el('label', 'rec-field');
      const offlineInput = el('input');
      offlineInput.type = 'text'; offlineInput.inputMode = 'decimal';
      offlineInput.placeholder = '买家实际付给店家的金额（元）';
      if (Number.isSafeInteger(row.offline_paid_cents)) offlineInput.value = (row.offline_paid_cents / 100).toFixed(2);
      offlineLabel.append(el('span', '', '线下实收金额（元）'), offlineInput);
      const offlineBtn = btn('保存线下收款');
      const offlineNote = el('p', 'rec-muted', '用于买家绕过平台付款的单（如微信/转账）：登记后利润按这个金额计算，平台状态不变。');
      const offlineError = el('p', 'rec-error'); offlineError.hidden = true;
      offlineBtn.onclick = async () => {
        offlineError.hidden = true;
        const raw = String(offlineInput.value || '').trim();
        if (!raw) { offlineError.textContent = '请填写线下实收金额'; offlineError.hidden = false; return; }
        const amount = Number(raw);
        if (!Number.isFinite(amount) || amount <= 0) { offlineError.textContent = '请输入有效金额'; offlineError.hidden = false; return; }
        offlineBtn.disabled = true;
        try {
          await readJson(await call('records/bind', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ order_id: row.order_id, offline_paid_cents: Math.round(amount * 100) }),
          }));
          d.close(); flash('已保存线下收款'); await load();
        } catch (e) {
          offlineError.textContent = e.message || '保存失败'; offlineError.hidden = false;
        } finally { offlineBtn.disabled = false; }
      };
      offlineWrap.append(offlineLabel, offlineBtn, offlineNote, offlineError);
      const error = el('p', 'rec-error'); error.hidden = true;
      const submit = btn('保存成本', 'primary'); submit.type = 'submit'; submit.disabled = !row.order_id;
      const cancel = btn('取消'); cancel.type = 'button'; cancel.onclick = () => d.close();
      const ops = el('div', 'rec-form-ops'); ops.append(cancel, submit);
      form.append(valueWrap, hint, error, ops);
      form.onsubmit = async event => {
        event.preventDefault();
        error.hidden = true;
        const raw = String(value.value || '').trim();
        // 留空＝自动；填写＝手填整单总成本。接口契约：{order_id, mode, cost_cents(分)}。
        const payload = { order_id: row.order_id, mode: raw ? 'manual' : 'auto' };
        if (raw) {
          const amount = Number(raw);
          if (!Number.isFinite(amount) || amount < 0) { error.textContent = '请输入有效金额'; error.hidden = false; return; }
          payload.cost_cents = Math.round(amount * 100);
        }
        submit.disabled = true;
        try {
          await readJson(await call('records/cost', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }));
          d.close(); flash('成本已保存'); await load();
        } catch (e) {
          error.textContent = e.message || '保存失败'; error.hidden = false;
        } finally { submit.disabled = false; }
      };
      body_.append(scope, wandaBox, offlineWrap, form);
      d.showModal();
    }

    /* 同买家 + 同店铺 + 金额完全一致的报价都列出来；送达状态只作提示和排序，
       不把「核价成功但没记录送达时间」的报价挡在门外。 */
    function candidates(row) {
      const amount = Math.round(Number(row.amount_yuan || 0) * 100);
      return (data?.quotes || [])
        .filter(q => q.buyer_id === row.buyer_id && String(q.shop_id) === String(row.shop_id)
          && Math.round(Number(q.total_sell_yuan || 0) * 100) === amount && !quoteOrder.has(q.quote_id))
        .map(quote => ({ quote, state: quoteState(quote, Date.now()) }))
        .sort((a, b) => (b.state[0] === '实际送达' ? 1 : 0) - (a.state[0] === '实际送达' ? 1 : 0));
    }
    function openBind(row) {
        // 订单视图会裁掉报价列表；需要绑定时按需补拉一次报价。
        if (!(data?.quotes || []).length && !window.__recQuotesLoaded) {
          window.__recQuotesLoaded = true;
          call('records?view=quotes').then(readJson).then(res => {
            if (res && Array.isArray(res.quotes)) { data.quotes = res.quotes; }
            openBind(row);
          }).catch(() => { window.__recQuotesLoaded = false; });
        }
      const d = ensureDrawer();
      const body_ = d.querySelector('.rec-drawer-body');
      d.querySelector('h2').textContent = '绑定报价 / 补录购票信息';
      body_.replaceChildren();
      const scope = el('div', 'rec-kv-grid');
      kv(scope, '订单', row.platform_order_id || row.order_id);
      kv(scope, '成交金额', money(row.amount_yuan));
      kv(scope, '买家', `${row.buyer_name || row.buyer_id || '—'}`);
      const list = candidates(row);
      const notes = el('p', 'rec-sub', list.length
        ? `找到 ${list.length} 条同额报价（同买家 + 同店铺 + 金额一致）。优先选择「实际送达」的记录；「核价成功·待送达」请核对影片、场次、座位后再绑定。`
        : '没有可核对的同额报价，可在下方补录购票信息。');
      body_.append(scope, notes);
      const form = el('form', 'rec-form');
      let picked = list.length === 1 ? list[0].quote.quote_id : '';
      if (list.length) {
        const group = el('div', 'rec-candidates');
        for (const { quote, state } of list) {
          const label = el('label', 'rec-candidate');
          const radio = el('input'); radio.type = 'radio'; radio.name = 'candidate'; radio.value = quote.quote_id;
          radio.checked = picked === quote.quote_id;
          radio.onchange = () => { picked = quote.quote_id; };
          const text = el('span');
          const head_ = el('span', 'rec-candidate-head');
          head_.append(el('strong', '', `${quote.movie || '影片待核对'} · ${quote.show || '场次待核对'}`), tag(state[0], state[1]));
          text.append(head_, el('span', 'rec-muted', `${quote.cinema || ''} · ${(quote.seats || []).join('、')} · ${money(quote.total_sell_yuan)} · ${dt(quote.created_at)}`));
          label.append(radio, text); group.append(label);
        }
        form.append(group);
      }
      const manual = el('div', 'rec-manual');
      manual.append(el('h3', '', '手工补录购票信息'));
      const mk = (label, input) => { const box = el('label', 'rec-field'); box.append(el('span', '', label), input); return box; };
      const movie = el('input'); movie.placeholder = '影片名称';
      const cinema = el('input'); cinema.placeholder = '影院';
      const show = el('input'); show.placeholder = '日期及时间';
      const seats = el('input'); seats.placeholder = '如 7排9座、7排10座';
      const qty = el('input'); qty.type = 'number'; qty.min = '1'; qty.placeholder = '张数';
      manual.append(mk('影片', movie), mk('影院', cinema), mk('场次', show), mk('座位', seats), mk('张数', qty));
      /* 票面文字解析：粘贴别人的票面文字，自动填上面几项 */
      const pasteWrap = el('div', 'rec-paste');
      pasteWrap.append(el('h3', '', '粘贴票面文字（自动识别）'));
      const pasteArea = el('textarea', 'rec-textarea');
      pasteArea.rows = 5;
      pasteArea.placeholder = '把票面上的文字整段粘进来，例如：\n取票码:2068 1100 2714 63\n王俊凯“当·潮汐漫溢”演唱会\n12月11日(周五)18:20 6号RealD厅\n8排14座 8排13座\n天津河东万达广场店';
      const parseBtn = btn('解析并填入');
      const parseNote = el('p', 'rec-muted', '只提取影院 / 影片 / 场次 / 座位 / 取票码，其余文字忽略；识别不准可以直接改。');
      parseBtn.type = 'button';
      parseBtn.onclick = () => {
        const parsed = parseTicketText(pasteArea.value);
        if (parsed.movie) movie.value = parsed.movie;
        if (parsed.cinema) cinema.value = parsed.cinema;
        if (parsed.show) show.value = parsed.show;
        if (parsed.seats.length) seats.value = parsed.seats.join('、');
        if (parsed.seats.length) qty.value = String(parsed.seats.length);
        const got = [parsed.movie && '影片', parsed.cinema && '影院', parsed.show && '场次', parsed.seats.length && '座位'].filter(Boolean);
        parseNote.textContent = got.length
          ? `已识别：${got.join(' / ')}${parsed.ticketCode ? `，取票码 ${parsed.ticketCode}` : ''}。请核对后保存。`
          : '没有识别到可用的购票信息，请手动填写。';
        parseNote.className = got.length ? 'rec-muted rec-positive' : 'rec-muted';
        parsedTicketCode = parsed.ticketCode || '';
      };
      pasteWrap.append(pasteArea, parseBtn, parseNote);
      manual.append(pasteWrap);
      let parsedTicketCode = '';
      const error = el('p', 'rec-error'); error.hidden = true;
      const submit = btn('确认', 'primary'); submit.type = 'submit';
      const cancel = btn('取消'); cancel.type = 'button'; cancel.onclick = () => d.close();
      const ops = el('div', 'rec-form-ops'); ops.append(cancel, submit);
      form.append(manual, error, ops);
      form.onsubmit = async event => {
        event.preventDefault();
        error.hidden = true;
        const payload = { order_id: row.order_id };
        if (picked) payload.quote_id = picked;
        else {
          if (!movie.value.trim() && !cinema.value.trim()) { error.textContent = '请选择报价，或至少补录影片/影院'; error.hidden = false; return; }
          payload.purchase = { movie: movie.value.trim(), cinema: cinema.value.trim(), show: show.value.trim(), seats: seats.value.trim(), ticket_count: qty.value ? Number(qty.value) : undefined };
          if (parsedTicketCode) payload.note = '取票码 ' + parsedTicketCode;
        }
        submit.disabled = true;
        try {
          await readJson(await call('records/bind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }));
          d.close(); flash('已保存关联'); await load();
        } catch (e) {
          error.textContent = e.message || '保存失败'; error.hidden = false;
        } finally { submit.disabled = false; }
      };
      body_.append(form);
      d.showModal();
    }

    /* ---------- 生命周期 ---------- */
    const initialLoad = load();
    return {
      setVisible(value) { visible = value; if (value) { if (!data) load(); } },
      refresh() { return load(); },
      destroy() { version++; if (drawer) drawer.remove(); drawer = null; },
    };
  }
  window.initRecords = initOperations;
  window.__recordsReady__ = true;
})();
