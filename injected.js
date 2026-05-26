(function() {
  // Guard against double-injection (e.g. from cached old version still present)
  if (window.__aiDebugCompanionLoaded) return;
  window.__aiDebugCompanionLoaded = true;

  function sendToContentScript(type, payload) {
    window.postMessage({ source: 'ai-debug-companion', type, payload }, '*');
  }

  function makeId() {
    return (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : Math.random().toString(36).substring(2, 11);
  }

  // 1. Uncaught Errors & Rejections
  window.addEventListener('error', (e) => {
    sendToContentScript('LOG', {
      id: makeId(),
      type: 'error',
      message: `Uncaught Error: ${e.message}`,
      timestamp: new Date().toISOString(),
      details: { filename: e.filename, lineno: e.lineno, colno: e.colno, stack: e.error?.stack }
    });
  });

  window.addEventListener('unhandledrejection', (e) => {
    sendToContentScript('LOG', {
      id: makeId(),
      type: 'error',
      message: `Unhandled Promise Rejection: ${e.reason?.message || e.reason}`,
      timestamp: new Date().toISOString(),
      details: { stack: e.reason?.stack || null }
    });
  });

  // 2. Console — перехватываем только warn и log.
  // 2. Console — перехватываем error, warn и log.
  // setTimeout(0) выносит наш код за пределы синхронного стека вызовов —
  // Chrome не видит наш код при записи в chrome://extensions/.
  function patchConsole(method, logType) {
    const original = console[method];
    const boundOriginal = original.bind(console);
    console[method] = function(...args) {
      boundOriginal(...args); // оригинал синхронно
      const message = args.map(a => {
        try { return typeof a === 'object' ? JSON.stringify(a) : String(a); }
        catch (_) { return '[Unserializable]'; }
      }).join(' ');
      const timestamp = new Date().toISOString();
      const id = makeId();
      setTimeout(() => { // наш код асинхронно — вне стека
        sendToContentScript('LOG', { id, type: logType, message, timestamp });
      }, 0);
    };
  }
  patchConsole('error', 'console-error');
  patchConsole('warn',  'console-warn');
  patchConsole('log',   'console-log');
  patchConsole('info',  'console-info');

  // ReportingObserver для deprecation/intervention
  if (typeof ReportingObserver !== 'undefined') {
    const observer = new ReportingObserver((reports) => {
      reports.forEach(report => {
        sendToContentScript('LOG', {
          id: makeId(),
          type: 'console-error',
          message: `[${report.type}] ${report.body?.message || JSON.stringify(report.body)}`,
          timestamp: new Date().toISOString()
        });
      });
    }, { buffered: true });
    observer.observe();
  }

  // 3. Network — Fetch
  const originalFetch = window.fetch;
  window.fetch = async function(...args) {
    const url = (args[0] instanceof Request) ? args[0].url : args[0];
    const method = (args[1]?.method || (args[0] instanceof Request ? args[0].method : 'GET')).toUpperCase();
    try {
      const response = await originalFetch.apply(this, args);
      if (!response.ok) {
        sendToContentScript('LOG', {
          id: makeId(),
          type: 'network',
          message: `Fetch ${method} failed: ${response.status} ${response.statusText} — ${url}`,
          timestamp: new Date().toISOString(),
          details: { url, method, status: response.status }
        });
      }
      return response;
    } catch (error) {
      sendToContentScript('LOG', {
        id: makeId(),
        type: 'network',
        message: `Fetch ${method} network error — ${url}: ${error.message}`,
        timestamp: new Date().toISOString(),
        details: { url, method, error: error.message }
      });
      throw error;
    }
  };

  // 4. Network — XMLHttpRequest (jQuery, Axios fallback и др.)
  const OriginalXHR = window.XMLHttpRequest;
  function PatchedXHR() {
    const xhr = new OriginalXHR();
    let _method = 'GET', _url = '';
    const originalOpen = xhr.open.bind(xhr);
    xhr.open = function(method, url, ...rest) {
      _method = (method || 'GET').toUpperCase();
      _url = url;
      return originalOpen(method, url, ...rest);
    };
    xhr.addEventListener('load', function() {
      if (xhr.status >= 400) {
        sendToContentScript('LOG', {
          id: makeId(),
          type: 'network',
          message: `XHR ${_method} failed: ${xhr.status} ${xhr.statusText} — ${_url}`,
          timestamp: new Date().toISOString(),
          details: { url: _url, method: _method, status: xhr.status }
        });
      }
    });
    xhr.addEventListener('error', function() {
      sendToContentScript('LOG', {
        id: makeId(),
        type: 'network',
        message: `XHR ${_method} network error — ${_url}`,
        timestamp: new Date().toISOString(),
        details: { url: _url, method: _method }
      });
    });
    return xhr;
  }
  PatchedXHR.prototype = OriginalXHR.prototype;
  window.XMLHttpRequest = PatchedXHR;

  // 5. Действия пользователя — клики
  window.addEventListener('click', (e) => {
    const target = e.target;
    if (!target) return;
    const tag = target.tagName.toLowerCase();
    let identifier = tag;
    if (target.id) identifier += `#${target.id}`;
    else if (target.className && typeof target.className === 'string') {
      const classes = target.className.split(' ').filter(c => c.length > 0).slice(0, 3).join('.');
      if (classes) identifier += `.${classes}`;
    }
    let text = target.innerText?.trim().slice(0, 60) || target.getAttribute('aria-label') || target.title || target.value || '';
    if (text) text = ` — "${text.replace(/\n/g, ' ')}"`;
    sendToContentScript('ACTION', {
      id: makeId(),
      time: new Date().toISOString(),
      kind: 'click',
      action: `Clicked <${identifier}>${text}`
    });
  }, { capture: true });

  // 6. Действия пользователя — SPA-навигация (pushState / replaceState / popstate)
  function patchHistory(method) {
    const original = history[method];
    history[method] = function(...args) {
      const result = original.apply(this, args);
      sendToContentScript('ACTION', {
        id: makeId(),
        time: new Date().toISOString(),
        kind: 'navigation',
        action: `Navigation (${method}): ${args[2] || window.location.href}`
      });
      return result;
    };
  }
  patchHistory('pushState');
  patchHistory('replaceState');

  window.addEventListener('popstate', () => {
    sendToContentScript('ACTION', {
      id: makeId(),
      time: new Date().toISOString(),
      kind: 'navigation',
      action: `Navigation (popstate): ${window.location.href}`
    });
  });

})();
