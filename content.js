// Inject our script into the main world to access variables, errors, and fetch
const script = document.createElement('script');
script.src = chrome.runtime.getURL('injected.js');
(document.head || document.documentElement).appendChild(script);
script.onload = () => { script.remove(); };

let logs = [];
let actionHistory = [];

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || event.data.source !== 'ai-debug-companion') return;

  if (event.data.type === 'LOG') {
    logs.push(event.data.payload);
    if (logs.length > 300) logs.shift();
  } else if (event.data.type === 'ACTION') {
    actionHistory.push(event.data.payload);
    if (actionHistory.length > 100) actionHistory.shift();
  }
});

// Исправлено: return true для надёжной асинхронной доставки ответа
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'GET_STATE') {
    sendResponse({
      logs,
      actionHistory,
      url: window.location.href,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      userAgent: navigator.userAgent,
      domSnapshot: captureSimplifiedDOM(),
      localStorage: getLocalStorage(),
      sessionStorage: getSessionStorage()
    });
    return true; // держим канал для async
  }
  if (request.action === 'CLEAR_LOGS') {
    logs = [];
    actionHistory = [];
    sendResponse({ ok: true });
    return; // синхронный — не return true
  }
  // Неизвестный тип — не возвращаем true, не вешаем канал
});

function captureSimplifiedDOM() {
  const clone = document.body.cloneNode(true);
  const elementsToRemove = clone.querySelectorAll('script, style, svg, iframe, canvas');
  elementsToRemove.forEach(el => el.remove());

  const allEls = clone.querySelectorAll('*');
  allEls.forEach(el => {
    if (el.getAttribute('class') === '') el.removeAttribute('class');
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  });

  // Исправлено: ограничение размера DOM-снапшота до 15000 символов
  const html = clone.innerHTML;
  const LIMIT = 15000;
  return html.length > LIMIT
    ? html.substring(0, LIMIT) + '\n<!-- DOM truncated, showing first 15000 chars -->'
    : html;
}

function getStorage(storage, label) {
  let data = {};
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key) {
        const val = storage.getItem(key) || '';
        data[key] = val.length > 500 ? val.substring(0, 500) + '... (truncated)' : val;
      }
    }
  } catch (e) {
    return { error: `Could not access ${label}` };
  }
  return data;
}

function getLocalStorage()   { return getStorage(window.localStorage,   'localStorage'); }
function getSessionStorage() { return getStorage(window.sessionStorage, 'sessionStorage'); }
