// sidepanel.js — логика агентской панели

// ── Состояние ────────────────────────────────────────────────────────────────
let selectedTabId = null;
let pendingCommands = [];
let isRunning = false;
let chatRegistered = false;
let lastProcessedBlockSent = '';

// ── DOM-элементы ─────────────────────────────────────────────────────────────
const tabSelect          = document.getElementById('tab-select');
const refreshTabsBtn     = document.getElementById('refresh-tabs');
const setTabBtn          = document.getElementById('set-tab');
const screenshotWrap     = document.getElementById('screenshot-wrap');
const screenshotPlaceholder = document.getElementById('screenshot-placeholder');
const chatStatusEl       = document.getElementById('chat-status');
const chatStatusText     = document.getElementById('chat-status-text');
const reinitBtn          = document.getElementById('reinit-btn');
const resetBtn           = document.getElementById('reset-btn');
const statusDot          = document.getElementById('status-dot');
const statusText         = document.getElementById('status-text');
const commandsList       = document.getElementById('agent-commands-list');
const runBtn             = document.getElementById('run-btn');
const clearCommandsBtn   = document.getElementById('clear-commands-btn');
const scanBtn            = document.getElementById('scan-btn');
const unregisterChatBtn  = document.getElementById('unregister-chat-btn');
const appTabStatus       = document.getElementById('app-tab-status');
const manualInput        = document.getElementById('manual-input');
const manualRunBtn       = document.getElementById('manual-run-btn');
const logWrap            = document.getElementById('log-wrap');
const screenshotBtn      = document.getElementById('screenshot-btn');
const captureBtn         = document.getElementById('capture-btn');
const copyReportBtn      = document.getElementById('copy-report-btn');
const searchChatBtn      = document.getElementById('search-chat-btn');
const clearLogBtn        = document.getElementById('clear-log-btn');
const copyLogBtn         = document.getElementById('copy-log-btn');

// ── Инициализация ─────────────────────────────────────────────────────────────
// Сначала восстанавливаем сессию (async), внутри неё загружаем вкладки
restoreSession();

chrome.storage.local.onChanged.addListener((changes) => {
  if (changes.chatTabId || changes.chatInputSelector) {
    restoreSession();
  }
});

// Слушаем сигналы от background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'AGENT_BLOCK_FOUND') {
    onAgentBlockFound(msg.commands);
  }
  if (msg.type === 'CHAT_INPUT_REGISTERED') {
    chatRegistered = true;
    setChatStatus(true, `Connected`, msg.tabId);
    log('ok', '✓', `Chat input registered: ${msg.selector}`);
  }
});

// ── Reset — сбросить все настройки ───────────────────────────────────────────
resetBtn.addEventListener('click', async () => {
  if (!confirm('Clear all saved settings (app tab, chat tab, registration)?')) return;
  await sendMsg({ type: 'CLEAR_STORAGE' });
  selectedTabId = null;
  chatRegistered = false;
  lastProcessedBlockSent = '';
  pendingCommands = [];
  window.__lastCapturedData = null;
  tabSelect.value = '';
  screenshotWrap.innerHTML = '<span id="screenshot-placeholder">No tab selected</span>';
  if (appTabStatus) { appTabStatus.textContent = ''; }
  setChatStatus(false, 'Not registered');
  setStatus('idle', 'Idle — waiting for agent block');
  renderCommandsList([]);
  logWrap.innerHTML = '';
  log('ok', '✓', 'All settings cleared');
});

// ── Reinit — инжектировать скрипты заново ────────────────────────────────────
reinitBtn.addEventListener('click', async () => {
  log('info', '⟳', 'Reinitializing...');

  // 1. Берём текущую активную вкладку — пользователь должен быть на странице чата
  const activeTabs = await new Promise(r => chrome.tabs.query({ active: true, currentWindow: true }, r));
  const chatTab = activeTabs?.[0];

  if (!chatTab) {
    log('error', '✗', 'No active tab found');
    return;
  }

  const knownChats = ['claude.ai', 'chatgpt.com', 'chat.openai.com', 'gemini.google.com', 'aistudio.google.com', 'deepseek.com'];
  const isChatPage = knownChats.some(h => chatTab.url?.includes(h));
  if (!isChatPage) {
    log('warn', '⚠', `Current tab is not a known chat: ${chatTab.url?.slice(0,60)}`);
    log('info', 'ℹ', 'Switch to your AI chat tab first, then press Reinit');
    return;
  }

  // 2. Всегда реинжектируем — сбрасываем флаг и загружаем свежую версию скрипта
  chrome.scripting.executeScript({
    target: { tabId: chatTab.id },
    func: (skip) => {
      window.__aiAgentChatContentLoaded = false;
      window.__aiAgentLastProcessedBlockVal = skip || '';
    },
    args: [lastProcessedBlockSent || '']
  }, () => {
    chrome.scripting.executeScript({
      target: { tabId: chatTab.id },
      files: ['chat_content.js']
    }, () => {
      if (chrome.runtime.lastError) {
        log('error', '✗', `Inject failed: ${chrome.runtime.lastError.message}`);
        return;
      }
      log('ok', '⚡', `chat_content.js injected into tab ${chatTab.id}`);

      // Автоматически регистрируем поле ввода
      chrome.scripting.executeScript({
        target: { tabId: chatTab.id },
        func: () => {
          const selectors = [
            '[data-testid="chat-input"]',              // Claude.ai
            'textarea#prompt-textarea',                  // ChatGPT old
            'textarea[placeholder*="ChatGPT"]',
            'textarea[placeholder*="Ask"]',
            'textarea[placeholder*="Спросите"]',
            'textarea.wcDTda_fallbackTextarea',          // ChatGPT fallback
            'div[contenteditable][class*="ProseMirror"]', // Gemini
            '[contenteditable="true"][data-lexical-editor]',
            'div[contenteditable="true"]',
            'textarea[placeholder]'
          ];
          for (const sel of selectors) {
            if (document.querySelector(sel)) return sel;
          }
          return null;
        }
      }, (r) => {
        const sel = r?.[0]?.result;
        if (sel) {
          chrome.runtime.sendMessage({
            type: 'REGISTER_CHAT_INPUT_FROM_PANEL',
            selector: sel,
            tabId: chatTab.id
          });
          log('ok', '✓', `Chat input auto-registered: ${sel}`);
              setChatStatus(true, 'Connected', chatTab.id);
        } else {
          setChatStatus(false, `Activated — click in chat input to register`);
        }
      });
    });

    // 3. Сохраняем chatTabId
    chrome.storage.local.set({ chatTabId: chatTab.id });
  });
});

// ── Companion: загрузка данных ───────────────────────────────────────────────
async function loadCompanionData() {
  if (!selectedTabId) {
    const wrap = document.getElementById('companion-data');
    if (wrap) wrap.innerHTML = '<div style="color:var(--warn);font-size:12px">⚠ Select app tab first (App Tab → Set)</div>';
    return;
  }
  const resp = await sendMsg({ type: 'GET_DEBUG_DATA' });
  const wrap = document.getElementById('companion-data');
  if (!wrap) return;
  if (resp.error) {
    wrap.innerHTML = `<div style="color:var(--danger);font-size:12px">✗ ${escHtml(resp.error)}<br><small>Reload app tab and press Set</small></div>`;
    return;
  }
  const d = resp.data;
  const errors = d.logs.filter(l => ['error','console-error','console-warn'].includes(l.type));
  const network = d.logs.filter(l => l.type === 'network');
  const errColor = errors.length > 0 ? 'var(--danger)' : 'var(--green)';
  const netColor = network.length > 0 ? 'var(--warn)' : 'var(--green)';

  wrap.innerHTML = `
    <div style="font-size:11px;color:var(--text2);margin-bottom:8px">📍 ${escHtml(d.url?.slice(0,55) || '')}</div>

    <div style="display:flex;gap:12px;margin-bottom:10px">
      <div style="text-align:center;flex:1">
        <div style="font-size:22px;font-weight:700;color:${errColor}">${errors.length}</div>
        <div style="font-size:10px;color:var(--text2);text-transform:uppercase">Errors</div>
      </div>
      <div style="text-align:center;flex:1">
        <div style="font-size:22px;font-weight:700;color:${netColor}">${network.length}</div>
        <div style="font-size:10px;color:var(--text2);text-transform:uppercase">Network</div>
      </div>
      <div style="text-align:center;flex:1">
        <div style="font-size:22px;font-weight:700;color:var(--accent)">${d.actionHistory.length}</div>
        <div style="font-size:10px;color:var(--text2);text-transform:uppercase">Actions</div>
      </div>
    </div>

    ${errors.length > 0 ? `
    <div style="font-size:11px;font-weight:700;margin-bottom:4px;color:var(--text)">🔴 Errors</div>
    ${errors.slice(-5).map(l => `
      <div style="font-size:11px;padding:4px 6px;background:rgba(255,77,109,.08);border-radius:4px;margin-bottom:3px;color:#fca5a5;word-break:break-word">
        ${escHtml(l.message.slice(0, 120))}
      </div>`).join('')}` : ''}

    ${network.length > 0 ? `
    <div style="font-size:11px;font-weight:700;margin:8px 0 4px;color:var(--text)">🌐 Network</div>
    ${network.slice(-3).map(l => `
      <div style="font-size:11px;padding:4px 6px;background:rgba(251,191,36,.08);border-radius:4px;margin-bottom:3px;color:#fde68a;word-break:break-word">
        ${escHtml(l.message.slice(0, 120))}
      </div>`).join('')}` : ''}

    ${d.actionHistory.length > 0 ? `
    <div style="font-size:11px;font-weight:700;margin:8px 0 4px;color:var(--text)">🖱️ Last actions</div>
    ${d.actionHistory.slice(-5).map(a => `
      <div style="font-size:11px;padding:2px 0;color:var(--text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
        ${escHtml(a.action.slice(0, 80))}
      </div>`).join('')}` : ''}
  `;
}

// ── Загрузка вкладок ──────────────────────────────────────────────────────────
function loadTabs() {
  chrome.runtime.sendMessage({ type: 'GET_TABS' }, (resp) => {
    if (chrome.runtime.lastError || !resp?.tabs) return;
    tabSelect.innerHTML = '<option value="">— select tab —</option>';
    resp.tabs.forEach(tab => {
      const opt = document.createElement('option');
      opt.value = tab.id;
      opt.textContent = truncate(tab.title || tab.url, 50);
      opt.title = tab.url;
      if (tab.id === selectedTabId) opt.selected = true;
      tabSelect.appendChild(opt);
    });
    // Если вкладка уже выбрана из сессии — выбираем её в select и делаем скриншот
    if (selectedTabId) {
      const found = tabSelect.querySelector(`option[value="${selectedTabId}"]`);
      if (found) {
        tabSelect.value = selectedTabId;
      } else {
        // Вкладка не в списке — добавляем placeholder чтобы не сбрасывать ID
        log('warn', '⚠', `App tab ${selectedTabId} not in list — it may have been reloaded. Press ↺ to refresh.`);
      }
      // Скриншот делаем в любом случае — вкладка может быть живой даже если не в select
      takeScreenshot();
    }
  });
}

function restoreSession() {
  chrome.storage.local.get(['agentTabId', 'chatTabId', 'chatInputSelector'], (data) => {
    if (data.agentTabId) {
      selectedTabId = data.agentTabId;
      log('info', 'ℹ', `Session restored: app tab ${selectedTabId}`);
    }
    if (data.chatTabId) {
      // Проверяем что скрипт реально загружен, прежде чем показывать зелёный статус
      chrome.scripting.executeScript({
        target: { tabId: data.chatTabId },
        func: () => window.__aiAgentChatContentLoaded
      }, (results) => {
        const loaded = results?.[0]?.result === true;
        chatRegistered = loaded;
        if (loaded) {
          setChatStatus(true, `Connected`, data.chatTabId);
        } else {
          setChatStatus(false, `Tab saved but script not active — press ⚡ Activate chat`);
        }
      });
    }
    // Загружаем вкладки ПОСЛЕ восстановления selectedTabId — чтобы нужная была выбрана в select
    loadTabs();
  });
}

// ── Выбор вкладки приложения ──────────────────────────────────────────────────
refreshTabsBtn.addEventListener('click', loadTabs);

setTabBtn.addEventListener('click', () => {
  const id = parseInt(tabSelect.value);
  if (!id) { log('warn', '⚠', 'Select a tab first'); return; }
  selectedTabId = id;
  chrome.runtime.sendMessage({ type: 'REGISTER_APP_TAB', tabId: id }, () => {
    const tabTitle = tabSelect.options[tabSelect.selectedIndex].textContent;
    log('ok', '✓', `App tab set: ${tabTitle}`);
    log('info', 'ℹ', 'Press 📷 to take a screenshot');
    // Проверяем что content.js загружен на вкладке приложения
    chrome.tabs.sendMessage(id, { action: 'GET_STATE' }, (resp) => {
      if (chrome.runtime.lastError) {
        if (appTabStatus) appTabStatus.textContent = '⚠ Reload app tab (Ctrl+R) to activate Debug Companion';
        if (appTabStatus) appTabStatus.style.color = 'var(--warn)';
        log('warn', '⚠', 'App tab needs reload — press Ctrl+R on the app tab');
      } else {
        if (appTabStatus) appTabStatus.textContent = '✓ Debug Companion active';
        if (appTabStatus) appTabStatus.style.color = 'var(--green)';
      }
    });
  });
});

// ── Скриншот ──────────────────────────────────────────────────────────────────
function takeScreenshot() {
  chrome.runtime.sendMessage({ type: 'CAPTURE_SCREENSHOT' }, (resp) => {
    if (chrome.runtime.lastError || !resp) return;
    if (resp.error) { log('warn', '⚠', `Screenshot: ${resp.error}`); return; }
    renderScreenshot(resp.dataUrl);
  });
}

function renderScreenshot(dataUrl) {
  screenshotWrap.innerHTML = '';
  const img = document.createElement('img');
  img.src = dataUrl;
  img.alt = 'App preview';

  const btn = document.createElement('button');
  btn.className = 'screenshot-refresh';
  btn.textContent = '↺';
  btn.title = 'Refresh screenshot';
  btn.addEventListener('click', (e) => { e.stopPropagation(); takeScreenshot(); });

  screenshotWrap.appendChild(img);
  screenshotWrap.appendChild(btn);
}

screenshotBtn.addEventListener('click', () => {
  if (!selectedTabId) { log('warn', '⚠', 'No app tab selected'); return; }
  log('info', '📷', 'Taking screenshot...');
  takeScreenshot();
});

// ── Поиск по чату ─────────────────────────────────────────────────────────────
searchChatBtn?.addEventListener('click', () => {
  chrome.storage.local.get(['chatTabId'], (data) => {
    const tabId = data.chatTabId;
    if (!tabId) { log('warn', '⚠', 'No chat tab — press ⚡ Activate chat first'); return; }
    chrome.scripting.executeScript({
      target: { tabId },
      files: ['chat_search.js']
    }, () => {
      if (chrome.runtime.lastError) {
        log('error', '✗', `Search: ${chrome.runtime.lastError.message}`);
      } else {
        log('ok', '🔎', 'Search opened in chat — Esc to close, Enter to navigate');
      }
    });
  });
});

// ── Ручная регистрация/дерегистрация поля ввода ──────────────────────────────
unregisterChatBtn.addEventListener('click', () => {
  chatRegistered = false;
  pendingCommands = [];
  renderCommandsList([]);
  setStatus('idle', 'Idle — waiting for agent block');
  chrome.storage.local.remove(['chatInputSelector', 'chatTabId']);
  setChatStatus(false, 'Not connected');
  log('info', '✕', 'Chat disconnected — press ⚡ Activate chat to reconnect');
});



// ── Chat status ───────────────────────────────────────────────────────────────
function setChatStatus(ok, text, tabId) {
  chatStatusEl.className = 'chat-status' + (ok ? ' registered' : '');
  const dot = chatStatusEl.querySelector('.dot');
  dot.className = 'dot ' + (ok ? 'dot-ok' : 'dot-idle');
  chatStatusText.textContent = text;

  // Показываем URL вкладки для диагностики
  const infoEl = document.getElementById('chat-tab-info');
  if (infoEl && tabId) {
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) return;
      infoEl.textContent = `Tab ${tabId}: ${tab.url?.slice(0, 60) || '?'}`;
    });
  } else if (infoEl && !tabId) {
    infoEl.textContent = '';
  }
}

// ── Новый agent-блок из чата ─────────────────────────────────────────────────
function onAgentBlockFound(commands) {
  if (isRunning) {
    log('warn', '⚠', 'Agent is running, new block queued after current finishes');
    return;
  }
  // Запоминаем текущий блок чтобы не передавать его повторно при реинжекции
  lastProcessedBlockSent = commands.map(cmd => formatCommand(cmd)).join('\n');
  pendingCommands = commands;
  renderCommandsList(commands);
  setStatus('idle', `${commands.length} command(s) ready — press ▶ Run`);
  log('info', '📥', `Agent block received: ${commands.length} command(s)`);
}

function renderCommandsList(commands, currentIndex = -1) {
  commandsList.innerHTML = '';
  if (commands.length === 0) {
    commandsList.innerHTML = '<span style="color:var(--text2)">No commands yet.</span>';
    return;
  }
  commands.forEach((cmd, i) => {
    const div = document.createElement('div');
    div.className = 'cmd-line' +
      (i < currentIndex ? ' done' : '') +
      (i === currentIndex ? ' active' : '');
    div.textContent = formatCommand(cmd);
    commandsList.appendChild(div);
  });
  // Скроллим к активной строке
  const active = commandsList.querySelector('.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

function formatCommand(cmd) {
  switch (cmd.action) {
    case 'click':        return `click: ${cmd.selector}`;
    case 'type':         return `type: ${cmd.selector} = ${cmd.value}`;
    case 'select':       return `select: ${cmd.selector} = ${cmd.value}`;
    case 'check':        return `check: ${cmd.selector}`;
    case 'uncheck':      return `uncheck: ${cmd.selector}`;
    case 'scroll':       return `scroll: ${cmd.selector}`;
    case 'wait':         return `wait: ${cmd.ms}ms`;
    case 'wait_for':     return `wait_for: ${cmd.selector}`;
    case 'reload':       return `reload`;
    case 'snapshot':     return `snapshot (page elements)`;
    case 'get_text':     return `get_text: ${cmd.selector}`;
    case 'eval':         return `eval: ${cmd.value?.slice(0,40)}`;
    case 'count':        return `count: ${cmd.selector}`;
    case 'hover':        return `hover: ${cmd.selector}`;
    case 'get_attr':     return `get_attr: ${cmd.selector} ${cmd.value}`;
    case 'assert':       return `assert: ${cmd.selector} contains ${cmd.value}`;
    case 'capture':      return `capture (Debug Companion)`;
    case 'screenshot':   return `screenshot`;
    case 'send':         return `send → chat`;
    case 'dialog_accept':  return `dialog: accept`;
    case 'dialog_dismiss': return `dialog: dismiss`;
    case 'dialog_type':    return `dialog: type = ${cmd.value}`;
    default:             return cmd.action;
  }
}

// ── Запуск команд ─────────────────────────────────────────────────────────────
runBtn.addEventListener('click', () => {
  if (isRunning) return;
  if (pendingCommands.length === 0) { log('warn', '⚠', 'No commands to run'); return; }
  if (!selectedTabId) { log('warn', '⚠', 'No app tab selected'); return; }
  runCommands(pendingCommands);
});

// ── Ручной запуск команд ─────────────────────────────────────────────────────
manualRunBtn.addEventListener('click', () => {
  const text = manualInput.value.trim();
  if (!text) { log('warn', '⚠', 'Manual input is empty'); return; }
  if (!selectedTabId) { log('warn', '⚠', 'No app tab selected'); return; }

  // Парсим так же как agent-блок из чата
  const lines = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const commands = parseManualCommands(lines);
  if (commands.length === 0) { log('warn', '⚠', 'No valid commands found'); return; }

  pendingCommands = commands;
  renderCommandsList(commands);
  log('info', '⌨', `Manual: ${commands.length} command(s) loaded`);
  runCommands(commands);
});

function parseManualCommands(lines) {
  const commands = [];
  for (const line of lines) {
    if (line === 'capture')         { commands.push({ action: 'capture' }); continue; }
    if (line === 'send')            { commands.push({ action: 'send' }); continue; }
    if (line === 'reload')          { commands.push({ action: 'reload' }); continue; }
    if (line === 'screenshot')      { commands.push({ action: 'screenshot' }); continue; }
    if (line === 'snapshot')        { commands.push({ action: 'snapshot' }); continue; }
    if (line === 'dialog: accept')  { commands.push({ action: 'dialog_accept' }); continue; }
    if (line === 'dialog: dismiss') { commands.push({ action: 'dialog_dismiss' }); continue; }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const cmd = line.substring(0, colonIdx).trim();
    const rest = line.substring(colonIdx + 1).trim();

    if (cmd === 'wait')     { const ms = parseInt(rest); commands.push({ action: 'wait', ms: Number.isFinite(ms) ? ms : 1000 }); continue; }
    if (cmd === 'click')    { commands.push({ action: 'click', selector: rest }); continue; }
    if (cmd === 'scroll')   { commands.push({ action: 'scroll', selector: rest }); continue; }
    if (cmd === 'wait_for') { commands.push({ action: 'wait_for', selector: rest }); continue; }
    if (cmd === 'get_text') { commands.push({ action: 'get_text', selector: rest }); continue; }
    if (cmd === 'eval')     { commands.push({ action: 'eval', value: rest }); continue; }
    if (cmd === 'count')    { commands.push({ action: 'count', selector: rest }); continue; }
    if (cmd === 'hover')    { commands.push({ action: 'hover', selector: rest }); continue; }
    if (cmd === 'get_attr') {
      const parts = rest.split(' ');
      commands.push({ action: 'get_attr', selector: parts[0], value: parts.slice(1).join(' ') }); continue;
    }
    if (cmd === 'assert') {
      const idx = rest.indexOf(' contains ');
      if (idx !== -1) commands.push({ action: 'assert', selector: rest.slice(0,idx), value: rest.slice(idx+10) });
      continue;
    }
    if (cmd === 'send') {
      commands.push({ action: 'send', filter: rest || 'all' }); continue;
    }
    if (cmd === 'check')    { commands.push({ action: 'check', selector: rest }); continue; }
    if (cmd === 'uncheck')  { commands.push({ action: 'uncheck', selector: rest }); continue; }
    if (cmd === 'type' || cmd === 'select') {
      const eqIdx = rest.indexOf('=');
      if (eqIdx !== -1) {
        commands.push({ action: cmd, selector: rest.substring(0, eqIdx).trim(), value: rest.substring(eqIdx + 1).trim() });
      }
      continue;
    }
  }
  return commands;
}

// ── Принудительный скан чата ──────────────────────────────────────────────────
scanBtn.addEventListener('click', () => {
  chrome.storage.local.get(['chatTabId'], (data) => {
    const tabId = data.chatTabId;
    if (!tabId) { log('warn', '⚠', 'No chat tab registered'); return; }
    chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        if (window.__aiAgentScan) {
          const result = window.__aiAgentScan();
          return result ? 'found' : 'not_found';
        }
        return 'script_not_loaded';
      }
    }, (results) => {
      if (chrome.runtime.lastError) {
        log('error', '✗', chrome.runtime.lastError.message); return;
      }
      const r = results?.[0]?.result;
      if (r === 'found') {
        log('ok', '🔍', 'Agent block found and sent to panel');
      } else if (r === 'not_found') {
        log('warn', '⚠', 'No agent block found in chat — make sure the last AI message contains an agent block');
      } else {
        log('error', '✗', 'chat_content.js not loaded — press ⟳ Reinit first');
      }
    });
  });
});

clearCommandsBtn.addEventListener('click', () => {
  if (isRunning) return;
  pendingCommands = [];
  renderCommandsList([]);
  setStatus('idle', 'Idle — waiting for agent block');
});

async function runCommands(commands) {
  isRunning = true;
  runBtn.disabled = true;
  runBtn.textContent = '⏳ Running...';
  setStatus('running', 'Running commands...');

  let capturedData = null;
  let screenshotData = null;
  let snapshotData = null; // сбрасывается при каждом запуске
  const results = [];

  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i];
    renderCommandsList(commands, i);
    log('running', '▶', `Executing: ${formatCommand(cmd)}`);

    try {
      let result = '';

      // ── capture: получить Debug Companion данные ──
      if (cmd.action === 'capture') {
        const resp = await sendMsg({ type: 'GET_DEBUG_DATA' });
        if (resp.error) throw new Error(resp.error);
        capturedData = resp.data;
        result = `Captured: ${capturedData.logs.length} log(s), ${capturedData.actionHistory.length} action(s)`;
        log('ok', '✓', result);
        continue;
      }

      // ── snapshot: получить интерактивные элементы ───
      if (cmd.action === 'snapshot') {
        const resp = await sendMsg({ type: 'EXEC_COMMAND', command: cmd });
        if (resp.error) throw new Error(resp.error);
        const snap = String(resp.result || '');
        // Добавляем к накопленным данным, не перезаписываем
        snapshotData = (snapshotData ? snapshotData + '\n\n' : '') +
                       `[snapshot]\n${snap}`;
        log('ok', '🔍', `Snapshot: ${snap.split('\n').length} elements`);
        continue;
      }

      // ── get_text ──────────────────────────────────────
      if (cmd.action === 'get_text') {
        const resp = await sendMsg({ type: 'EXEC_COMMAND', command: cmd });
        if (resp.error) throw new Error(resp.error);
        const textResult = String(resp.result || '');
        // Накапливаем — не перезаписываем snapshotData
        snapshotData = (snapshotData ? snapshotData + '\n\n' : '') + 
                       `[get_text: ${cmd.selector}]\n${textResult}`;
        log('ok', '📄', `get_text (${textResult.length} chars): ${textResult.slice(0, 100)}`);
        continue;
      }

      // ── screenshot ────────────────────────────────
      if (cmd.action === 'screenshot') {
        const resp = await sendMsg({ type: 'CAPTURE_SCREENSHOT' });
        if (resp.error) throw new Error(resp.error);
        screenshotData = resp.dataUrl;
        renderScreenshot(resp.dataUrl);
        result = 'Screenshot taken';
        log('ok', '📷', result);
        continue;
      }

      // ── send: вставить результат в чат ───────────
      if (cmd.action === 'send') {
        if (!chatRegistered) {
          log('warn', '⚠', 'Chat input not registered — click in chat input field first');
          continue;
        }
        const filter = cmd.filter || 'all';
        const text = buildReport(capturedData, screenshotData, snapshotData, filter);
        const resp = await sendMsg({ type: 'INSERT_TO_CHAT', text });
        if (resp.error) throw new Error(resp.error);
        log('ok', '✉', 'Report inserted into chat — press Enter to send');
        continue;
      }

      // ── reload: обновить страницу ─────────────────
      if (cmd.action === 'reload') {
        await sendMsg({ type: 'EXEC_COMMAND', command: cmd });
        log('ok', '↺', 'Page reloading...');
        // Ждём пока страница перезагрузится
        await waitForTabLoad(selectedTabId);
        log('ok', '✓', 'Page reloaded');
        // Обновляем скриншот
        await delay(500);
        takeScreenshot();
        continue;
      }

      // ── wait: просто пауза (выполняем локально) ──
      if (cmd.action === 'wait') {
        await delay(cmd.ms);
        log('ok', '⏱', `Waited ${cmd.ms}ms`);
        continue;
      }

      // ── eval ─────────────────────────────────────────
      if (cmd.action === 'eval') {
        const resp = await sendMsg({ type: 'EXEC_COMMAND', command: cmd });
        if (resp.error) throw new Error(resp.error);
        const evalResult = String(resp.result || '');
        snapshotData = (snapshotData ? snapshotData + '\n\n' : '') +
                       `[eval: ${cmd.value?.slice(0,40)}]\n${evalResult}`;
        log('ok', '⚡', `eval → ${evalResult.slice(0, 120)}`);
        continue;
      }

      // ── count / get_attr / hover / assert ────────────
      if (['count','get_attr','hover','assert'].includes(cmd.action)) {
        const resp = await sendMsg({ type: 'EXEC_COMMAND', command: cmd });
        if (resp.error) throw new Error(resp.error);
        const result = String(resp.result || '');
        snapshotData = (snapshotData ? snapshotData + '\n' : '') +
                       `[${formatCommand(cmd)}] → ${result}`;
        log('ok', '✓', `${formatCommand(cmd)} → ${result}`);
        continue;
      }

      // ── Все остальные команды — на страницу ──────
      const resp = await sendMsg({ type: 'EXEC_COMMAND', command: cmd });
      if (resp.error) throw new Error(resp.error);
      log('ok', '✓', resp.result || formatCommand(cmd));

      // Скриншот не делаем автоматически — используйте кнопку 📷

    } catch (err) {
      log('error', '✗', `Error: ${err.message}`);
      renderCommandsList(commands, i);
      const lines = commandsList.querySelectorAll('.cmd-line');
      if (lines[i]) lines[i].classList.add('error-line');
      // Продолжаем выполнение остальных команд
    }

    results.push({ cmd: formatCommand(cmd) });
  }

  // Финал
  renderCommandsList(commands, commands.length); // все done
  setStatus('ok', `Done — ${commands.length} command(s) executed`);
  log('ok', '🏁', 'All commands executed');
  runBtn.disabled = false;
  runBtn.textContent = '▶ Run';
  isRunning = false;

  // Нажмите 📷 для обновления скриншота
}

// ── Формирование отчёта для чата ─────────────────────────────────────────────
function buildReport(data, screenshotDataUrl, snapshotData, filter) {
  filter = filter || 'all';
  const filters = filter === 'all' ? null : filter.split(',').map(s => s.trim());
  const show = (section) => !filters || filters.includes(section);

  if (!data && snapshotData) {
    return `## 🔍 Page Data\n\n\`\`\`\n${snapshotData.trim()}\n\`\`\``;
  }
  if (!data) return '[Agent: no data captured. Add `capture` or `snapshot` before `send`]';

  const parts = [
    `## 🐞 AI Debug Context Report`,
    `**Time:** ${new Date().toISOString()}`,
    `**URL:** ${data.url}`,
    `**Viewport:** ${data.viewport}`,
    ``
  ];

  const logs    = data.logs || [];
  const actions = data.actionHistory || [];
  const errors  = logs.filter(l => l.type === 'error' || l.type === 'console-error');
  const warns   = logs.filter(l => l.type === 'console-warn');
  const network = logs.filter(l => l.type === 'network');
  const allErrors = [...errors, ...warns];

  if (show('errors')) {
    parts.push(`#### 🔴 Errors & Warnings (${allErrors.length})`);
    if (allErrors.length === 0) {
      parts.push('_No errors._');
    } else {
      allErrors.forEach(l => {
        const icon = l.type === 'console-warn' ? '🟡' : '🔴';
        const det = l.details && Object.keys(l.details).length
          ? `\n\`\`\`json\n${JSON.stringify(l.details, null, 2)}\n\`\`\``
          : '';
        parts.push(`- ${icon} **[${l.timestamp}]** ${l.message}${det}`);
      });
    }
  }

  if (show('network')) {
    parts.push(`#### 🌐 Network Issues (${network.length})`);
    if (network.length === 0) {
      parts.push('_No network issues._');
    } else {
      network.forEach(l => parts.push(`- **[${l.timestamp}]** ${l.message}`));
    }
  }

  if (show('actions') && actions.length > 0) {
    parts.push(`#### 🖱️ User Actions (${actions.length})`);
    actions.forEach(a => {
      const icon = a.kind === 'navigation' ? '🔗' : '🖱️';
      parts.push(`- ${icon} **[${a.time}]** ${a.action}`);
    });
  }

  if (show('storage') && data.localStorage) {
    parts.push(`#### 💾 localStorage`);
    parts.push(`\`\`\`json\n${JSON.stringify(data.localStorage, null, 2)}\n\`\`\``);
  }

  if (snapshotData && show('snapshot')) {
    parts.push(`#### 🔍 Page Data`);
    parts.push('\`\`\`');
    parts.push(snapshotData.trim());
    parts.push('\`\`\`');
  }

  if (screenshotDataUrl) {
    parts.push(`#### 📷 Screenshot`);
    parts.push(`_[screenshot captured — ${new Date().toLocaleTimeString()}]_`);
  }

  return parts.join('\n');
}


// ── Log ───────────────────────────────────────────────────────────────────────
function log(type, icon, text) {
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  const now = new Date().toLocaleTimeString('en-GB', { hour12: false });
  entry.innerHTML = `
    <span class="log-icon">${icon}</span>
    <span class="log-text">${escHtml(text)}</span>
    <span class="log-time">${now}</span>
  `;
  logWrap.appendChild(entry);
  logWrap.scrollTop = logWrap.scrollHeight;
}

clearLogBtn.addEventListener('click', () => {
  logWrap.innerHTML = '';
});

copyLogBtn.addEventListener('click', async () => {
  const entries = logWrap.querySelectorAll('.log-entry');
  if (entries.length === 0) { log('warn', '⚠', 'Log is empty'); return; }
  const lines = Array.from(entries).map(el => {
    const icon = el.querySelector('.log-icon')?.textContent || '';
    const text = el.querySelector('.log-text')?.textContent || '';
    const time = el.querySelector('.log-time')?.textContent || '';
    return `[${time}] ${icon} ${text}`;
  });
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    const btn = copyLogBtn;
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
  } catch(e) {
    log('error', '✗', 'Copy failed: ' + e.message);
  }
});

// ── Status ────────────────────────────────────────────────────────────────────
function setStatus(type, text) {
  statusDot.className = 'dot dot-' + (type === 'ok' ? 'ok' : type === 'error' ? 'error' : type === 'running' ? 'running' : 'idle');
  statusText.textContent = text;
}

// ── Утилиты ───────────────────────────────────────────────────────────────────
function sendMsg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ error: chrome.runtime.lastError.message });
      } else {
        resolve(resp || {});
      }
    });
  });
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function waitForTabLoad(tabId) {
  return new Promise((resolve) => {
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    // Таймаут на случай если страница не даёт события
    setTimeout(resolve, 8000);
  });
}

function truncate(str, n) {
  return str.length > n ? str.slice(0, n) + '…' : str;
}

function escHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
