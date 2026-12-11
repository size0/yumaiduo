/* 报价管理 / 订单管理入口：加载记录页模块（新 UI），失败时给出可读提示。 */
const kind = (location.pathname.endsWith('/quotes') || location.pathname.endsWith('/quotes.html')) ? 'quotes' : 'orders';
const loadScript = src => new Promise((resolve, reject) => {
  const script = document.createElement('script');
  // 记录页改版后浏览器可能仍用旧缓存，这里带上时间戳强制取最新脚本。
  script.src = src + (src.includes('?') ? '&' : '?') + 'v=' + Date.now();
  script.onload = () => resolve();
  script.onerror = () => reject(Error('SCRIPT_LOAD_FAILED'));
  document.head.append(script);
});
const status = document.createElement('p');
status.className = 'agent-runtime-note';
status.setAttribute('role', 'status');
status.hidden = true;
document.querySelector('main').append(status);

async function boot() {
  await loadScript('records-pages.js');
  const controller = window.initRecords({
    initialView: kind,
    singleView: true,
    headingText: kind === 'quotes' ? '报价管理' : '订单管理',
    apiFetch: (path, options, shop) => window.agentWeb.call(path.replace(/^api\//, ''), options, shop),
    toast: message => { status.textContent = message; status.hidden = false; },
  });
  controller.setVisible(true);
  window.addEventListener('pagehide', event => {
    if (event.persisted) controller.setVisible(false);
    else controller.destroy();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) { controller.setVisible(true); controller.refresh(); }
  });
}
boot().catch(error => {
  status.hidden = false;
  status.textContent = '记录页加载失败（' + (error.message || '未知错误') + '），请刷新重试。';
});
