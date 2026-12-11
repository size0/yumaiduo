// Keep the conversation lab available while making the copied native UI the daily entry.
(() => {
  function route(){
    const page=location.hash.slice(1),routes={pricing:'rules',operations:'orders',business:'features',knowledge:'assistant',settings:'assistant',tools:'assistant',release:'assistant'};
    if(page==='debug')return;
    const recordsView=page==='operations'&&new URLSearchParams(location.search).get('view')==='quotes'?'quotes':null;
    const url=new URL('web/'+(recordsView||routes[page]||'assistant'),location.href);
    url.search=location.search;
    if(page==='knowledge')url.hash='knowledge';else if(page==='tools'){url.pathname=url.pathname.replace(/assistant$/, 'features');url.hash='sec-fish_reprice';}else if(page==='release')url.hash='runtime-status';
    location.replace(url);
  }
  window.addEventListener('hashchange',route);route();
})();
