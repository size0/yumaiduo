// Browser authentication stays in the browser; never store passwords or tokens.
(() => {
  const original = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    const method = String(init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (url.origin === location.origin && !['GET', 'HEAD'].includes(method)) {
      const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
      if ((headers.get('Content-Type') || '').split(';')[0] === 'application/json') {
        headers.set('X-Ticket-Admin-Request', '1');
        init = {...init, headers};
      }
    }
    return original(input, init);
  };
})();
