// background.js — service worker, координатор между вкладками

// Открыть Side Panel при клике на иконку расширения
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// Состояние агента — читаем из storage при каждом запросе,
// т.к. service worker может перезапуститься и потерять переменные
let agentTabId = null;
let chatTabId = null;
let chatInputSelector = null;

// Дедупликация agent-блоков
let lastAgentBlockKey = null;
let lastAgentBlockTimer = null;

// Восстанавливаем состояние при старте service worker
chrome.storage.local.get(['agentTabId', 'chatTabId', 'chatInputSelector'], (data) => {
  if (data.agentTabId)        agentTabId = data.agentTabId;
  if (data.chatTabId)         chatTabId = data.chatTabId;
  if (data.chatInputSelector) chatInputSelector = data.chatInputSelector;
  console.log('[Agent BG] State restored:', { agentTabId, chatTabId });
});

// Сообщения от sidepanel, chat_content и content скриптов
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  // --- Регистрация вкладок ---
  if (msg.type === 'REGISTER_APP_TAB') {
    agentTabId = msg.tabId;
    chrome.storage.local.set({ agentTabId });
    sendResponse({ ok: true });
  }

  if (msg.type === 'CLEAR_STORAGE') {
    agentTabId = null;
    chatTabId = null;
    chatInputSelector = null;
    chrome.storage.local.clear(() => sendResponse({ ok: true }));
    return true; // async
  }

  if (msg.type === 'REGISTER_CHAT_INPUT_FROM_PANEL') {
    chatTabId = msg.tabId;
    chatInputSelector = msg.selector;
    chrome.storage.local.set({ chatTabId, chatInputSelector });
    chrome.runtime.sendMessage({ type: 'CHAT_INPUT_REGISTERED', tabId: chatTabId, selector: chatInputSelector })
      .catch(() => {});
    sendResponse({ ok: true });
  }

  if (msg.type === 'REGISTER_CHAT_INPUT') {
    chatTabId = sender.tab?.id;
    chatInputSelector = msg.selector;
    chrome.storage.local.set({ chatTabId, chatInputSelector });
    chrome.runtime.sendMessage({ type: 'CHAT_INPUT_REGISTERED', tabId: chatTabId, selector: chatInputSelector })
      .catch(() => {});
    sendResponse({ ok: true });
    return;
  }

  // --- Запрос списка вкладок для выбора приложения ---
  if (msg.type === 'GET_TABS') {
    chrome.tabs.query({}, (tabs) => {
      const result = tabs
        .filter(t => t.url && !t.url.startsWith('chrome://') && !t.url.startsWith('chrome-extension://'))
        .map(t => ({ id: t.id, title: t.title, url: t.url, favIconUrl: t.favIconUrl }));
      sendResponse({ tabs: result });
    });
    return true;
  }

  // --- Скриншот вкладки приложения ---
  if (msg.type === 'CAPTURE_SCREENSHOT') {
    const tabId = agentTabId || msg.tabId;
    if (!tabId) { sendResponse({ error: 'No app tab selected' }); return; }

    // Делаем скриншот через executeScript + canvas — без переключения вкладки
    // Это избегает мигания окна приложения
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        sendResponse({ error: 'Tab not found' }); return;
      }
      chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          return new Promise((resolve) => {
            // html2canvas недоступен — используем встроенный API
            // Возвращаем просто флаг что вкладка живая
            resolve('alive');
          });
        }
      }, () => {
        // Делаем скриншот окна приложения напрямую
        // Если приложение в том же окне что и Side Panel — переключаемся тихо
        chrome.tabs.query({ active: true, windowId: tab.windowId }, (activeTabs) => {
          const prevTabId = activeTabs?.[0]?.id;
          if (prevTabId === tabId) {
            // Приложение уже активно — просто снимаем
            chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 60 }, (dataUrl) => {
              if (chrome.runtime.lastError) sendResponse({ error: chrome.runtime.lastError.message });
              else sendResponse({ dataUrl });
            });
          } else {
            // Переключаемся без анимации, снимаем, возвращаемся
            chrome.tabs.update(tabId, { active: true }, () => {
              setTimeout(() => {
                chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 60 }, (dataUrl) => {
                  chrome.tabs.update(prevTabId, { active: true });
                  if (chrome.runtime.lastError) sendResponse({ error: chrome.runtime.lastError.message });
                  else sendResponse({ dataUrl });
                });
              }, 150); // минимальная пауза
            });
          }
        });
      });
    });
    return true;
  }

  // --- Выполнить команду на вкладке приложения ---
  if (msg.type === 'EXEC_COMMAND') {
    const tabId = agentTabId;
    if (!tabId) { sendResponse({ error: 'No app tab selected' }); return; }

    // Патчим диалоги перед выполнением команд (dialog_accept/dismiss)
    if (['dialog_accept','dialog_dismiss','dialog_type'].includes(msg.command?.action)) {
      chrome.scripting.executeScript({ target: { tabId }, func: patchDialogs });
    }

    chrome.scripting.executeScript({
      target: { tabId },
      func: executeCommand,
      args: [msg.command]
    }, (results) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ result: results?.[0]?.result });
      }
    });
    return true;
  }

  // --- Получить Debug Companion данные с вкладки приложения ---
  if (msg.type === 'GET_DEBUG_DATA') {
    const tabId = agentTabId;
    if (!tabId) { sendResponse({ error: 'No app tab selected' }); return; }

    chrome.tabs.sendMessage(tabId, { action: 'GET_STATE' }, (response) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ data: response });
      }
    });
    return true;
  }

  // --- Вставить текст в поле чата ---
  if (msg.type === 'INSERT_TO_CHAT') {
    const tabId = chatTabId;
    if (!tabId) { sendResponse({ error: 'No chat tab registered' }); return; }

    chrome.scripting.executeScript({
      target: { tabId },
      func: insertTextToChat,
      args: [msg.text, chatInputSelector]
    }, (results) => {
      if (chrome.runtime.lastError) {
        sendResponse({ error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ result: results?.[0]?.result });
      }
    });
    return true;
  }

  // --- Сигнал от chat_content: найден agent-блок ---
  if (msg.type === 'AGENT_BLOCK_FOUND') {
    // Дедупликация: не пересылать одинаковый блок дважды подряд
    const blockKey = msg.commands.map(c => c.action + (c.selector||'') + (c.value||'') + (c.ms||'')).join('|');
    if (blockKey === lastAgentBlockKey) {
      sendResponse({ ok: true, duplicate: true });
      return;
    }
    lastAgentBlockKey = blockKey;
    // Сбрасываем ключ через 30 секунд чтобы можно было повторно отправить тот же блок
    clearTimeout(lastAgentBlockTimer);
    lastAgentBlockTimer = setTimeout(() => { lastAgentBlockKey = null; }, 30000);

    chrome.runtime.sendMessage({ type: 'AGENT_BLOCK_FOUND', commands: msg.commands })
      .catch(() => {});
    sendResponse({ ok: true });
  }
});

// ─── Функции, инжектируемые в страницу приложения ───────────────────────────

function executeCommand(command) {
  const { action, selector, value, ms } = command;

  function findEl(sel) {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`Element not found: ${sel}`);
    return el;
  }

  switch (action) {
    case 'click': {
      const el = findEl(selector);
      el.scrollIntoView({ block: 'center' });
      el.click();
      return `Clicked: ${selector}`;
    }
    case 'type': {
      const el = findEl(selector);
      el.focus();
      // React-совместимый способ: используем native setter
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
                        || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (nativeSetter) {
        nativeSetter.call(el, value);
      } else {
        el.value = value;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return `Typed into: ${selector}`;
    }
    case 'select': {
      const el = findEl(selector);
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return `Selected "${value}" in: ${selector}`;
    }
    case 'check': {
      const el = findEl(selector);
      if (el.getAttribute('role') === 'checkbox') {
        if (el.getAttribute('aria-checked') !== 'true') { el.click(); el.setAttribute('aria-checked', 'true'); }
      } else if (!el.checked) { el.click(); }
      return `Checked: ${selector}`;
    }
    case 'uncheck': {
      const el = findEl(selector);
      if (el.getAttribute('role') === 'checkbox') {
        if (el.getAttribute('aria-checked') !== 'false') { el.click(); el.setAttribute('aria-checked', 'false'); }
      } else if (el.checked) { el.click(); }
      return `Unchecked: ${selector}`;
    }
    case 'scroll': {
      const el = findEl(selector);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return `Scrolled to: ${selector}`;
    }
    case 'wait': {
      return new Promise(resolve => setTimeout(() => resolve(`Waited ${ms}ms`), ms));
    }
    case 'wait_for': {
      return new Promise((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const check = () => {
          if (document.querySelector(selector)) {
            resolve(`Element appeared: ${selector}`);
          } else if (Date.now() > deadline) {
            reject(new Error(`Timeout waiting for: ${selector}`));
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      });
    }
    case 'reload': {
      location.reload();
      return 'Reloading...';
    }
    case 'snapshot': {
      // Возвращает интерактивные элементы страницы: кнопки, ссылки, инпуты, заголовки
      const items = [];
      document.querySelectorAll('button, a, input, select, textarea, h1, h2, h3, h4, li, [role="button"], [role="listitem"]').forEach(el => {
        const tag = el.tagName.toLowerCase();
        const text = (el.innerText || el.value || el.placeholder || el.getAttribute('aria-label') || '').trim().slice(0, 80);
        const id = el.id ? `#${el.id}` : '';
        const cls = el.className && typeof el.className === 'string'
          ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.')
          : '';
        const selector = id || cls || tag;
        if (text || tag.startsWith('h')) items.push(`${tag}${selector}: "${text}"`);
      });
      return items.join('\n');
    }
    case 'get_text': {
      const el = selector ? document.querySelector(selector) : document.body;
      if (!el) return `Element not found: ${selector}`;
      return (el.innerText || el.textContent || '').trim().slice(0, 5000);
    }
    case 'eval': {
      // Используем Function constructor вместо eval — обходит некоторые CSP
      // но основной обход — executeScript выполняется в контексте расширения,
      // не страницы, поэтому CSP страницы не применяется
      try {
        const fn = new Function('return (' + value + ')');
        const result = fn();
        if (result && typeof result.then === 'function') {
          return result.then(r => String(r)).catch(e => `Promise error: ${e.message}`);
        }
        return result === undefined ? 'undefined' : String(result);
      } catch(e) {
        return `Eval error: ${e.message}`;
      }
    }
    case 'count': {
      return String(document.querySelectorAll(selector).length);
    }
    case 'get_attr': {
      const el = document.querySelector(selector);
      if (!el) return `Element not found: ${selector}`;
      return el.getAttribute(value) || '';
    }
    case 'hover': {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Element not found: ${selector}`);
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      return `Hovered: ${selector}`;
    }
    case 'assert': {
      const el = document.querySelector(selector);
      if (!el) return `FAIL: element not found: ${selector}`;
      const text = (el.innerText || el.textContent || '').trim();
      const contains = text.includes(value);
      return contains ? `PASS: "${selector}" contains "${value}"` : `FAIL: "${selector}" got "${text.slice(0,100)}"`;
    }
    case 'dialog_accept': {
      window.__agentDialogAction = 'accept';
      return 'Dialog: will accept next dialog';
    }
    case 'dialog_dismiss': {
      window.__agentDialogAction = 'dismiss';
      return 'Dialog: will dismiss next dialog';
    }
    case 'dialog_type': {
      window.__agentDialogValue = value;
      window.__agentDialogAction = 'type';
      return `Dialog: will type "${value}" into next prompt`;
    }
    default:
      return `Unknown command: ${action}`;
  }
}

// Патч диалогов — инжектируется отдельно перед командами
function patchDialogs() {
  if (window.__agentDialogPatched) return;
  window.__agentDialogPatched = true;

  const orig = { alert: window.alert, confirm: window.confirm, prompt: window.prompt };
  window.alert = function(msg) {
    console.log('[Agent] alert suppressed:', msg);
  };
  window.confirm = function(msg) {
    console.log('[Agent] confirm:', msg, '→', window.__agentDialogAction !== 'dismiss');
    return window.__agentDialogAction !== 'dismiss';
  };
  window.prompt = function(msg) {
    console.log('[Agent] prompt:', msg, '→', window.__agentDialogValue);
    return window.__agentDialogValue || '';
  };
}

function insertTextToChat(text, selector) {
  // Ищем поле ввода: сначала по сохранённому селектору, потом эвристически
  let input = selector ? document.querySelector(selector) : null;
  if (!input) {
    input = document.querySelector('[contenteditable="true"]')
         || document.querySelector('textarea[placeholder]')
         || document.querySelector('textarea');
  }
  if (!input) return { error: 'Chat input not found' };

  input.focus();
  if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
                                || Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (nativeInputValueSetter) {
      nativeInputValueSetter.call(input, text);
    } else {
      input.value = text;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    // contenteditable (Claude.ai, ChatGPT)
    document.execCommand('selectAll', false, null);
    document.execCommand('insertText', false, text);
  }
  return { ok: true };
}
