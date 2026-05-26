// chat_content.js — инжектируется в страницы чатов (Claude.ai, ChatGPT и др.)
// Следит за появлением agent-блоков и регистрирует поле ввода

(function() {
  if (window.__aiAgentChatContentLoaded) return;
  window.__aiAgentChatContentLoaded = true;

  // ── Регистрация поля ввода по клику ──────────────────────────────────────
  // Храним флаг в памяти — chrome.storage.session недоступен в content script
  let inputRegistered = false;

  document.addEventListener('click', (e) => {
    if (inputRegistered) return;

    // Ищем contenteditable у самого элемента или у предков (Claude.ai рендерит p/span внутри div[contenteditable])
    let el = e.target;
    let inputEl = null;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      inputEl = el;
    } else {
      // Идём вверх по DOM до 8 уровней
      let cur = el;
      for (let i = 0; i < 8; i++) {
        if (!cur) break;
        if (cur.getAttribute && cur.getAttribute('contenteditable') === 'true') {
          inputEl = cur;
          break;
        }
        cur = cur.parentElement;
      }
    }
    if (!inputEl) return;

    // Строим стабильный селектор
    let selector = buildSelector(inputEl);
    chrome.runtime.sendMessage({
      type: 'REGISTER_CHAT_INPUT',
      selector
    }, () => {
      if (chrome.runtime.lastError) return;
      inputRegistered = true;
      // Визуальный фидбэк
      const flash = document.createElement('div');
      flash.textContent = '✅ Agent: chat input registered';
      Object.assign(flash.style, {
        position: 'fixed', bottom: '80px', right: '24px', zIndex: '999999',
        background: '#4f46e5', color: '#fff', padding: '8px 14px',
        borderRadius: '8px', fontSize: '13px', fontFamily: 'system-ui',
        boxShadow: '0 4px 12px rgba(0,0,0,0.2)', transition: 'opacity 0.4s'
      });
      document.body.appendChild(flash);
      setTimeout(() => { flash.style.opacity = '0'; }, 1800);
      setTimeout(() => { flash.remove(); }, 2300);
    });
  }, { capture: true });

  // ── Наблюдатель за agent-блоками ─────────────────────────────────────────
  // Используем window-переменную чтобы Service Worker мог читать состояние
  if (!window.__aiAgentLastProcessedBlock) window.__aiAgentLastProcessedBlock = '';
  Object.defineProperty(window, '__aiAgentLastProcessedBlock', {
    get: () => window.__aiAgentLastProcessedBlockVal || '',
    set: (v) => { window.__aiAgentLastProcessedBlockVal = v; },
    configurable: true
  });

  function extractCodeText(codeEl) {
    // Универсальное извлечение текста из code-блока
    // Claude.ai: обычный textContent с \n
    // ChatGPT: <span> + <br> без \n
    // Используем innerText который правильно обрабатывает <br>
    let text = (codeEl.innerText || codeEl.textContent || '').trim();
    // Нормализуем: буквальный \n → реальный перенос (Claude.ai)
    text = text.replace(/\\n/g, '\n');
    return text;
  }

  // Проверяет является ли текст телом agent-блока (без заголовка "agent")
  function isAgentBody(text) {
    if (!text || text.length < 10) return false;
    const lines = text.trim().split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return false; // минимум 2 команды
    // Должна заканчиваться на send (или send: filter)
    if (!lines[lines.length - 1].trim().startsWith('send')) return false;
    const knownCmds = ['click','wait','capture','send','snapshot','reload',
                       'get_text','eval','scroll','type','select','assert',
                       'hover','count','get_attr','wait_for','check','uncheck',
                       'screenshot','dialog'];
    return lines.every(l => knownCmds.some(cmd => l.trim().startsWith(cmd)));
  }

  function isAgentBlock(codeEl) {
    const text = extractCodeText(codeEl);
    // Claude.ai: class="language-agent"
    if (codeEl.className && codeEl.className.includes('language-agent')) return true;
    // Claude.ai / ChatGPT: текст начинается с "agent\n"
    if (text.startsWith('agent\n') || text.startsWith('agent\r\n')) return true;
    // ChatGPT: первый span = "agent"
    const firstSpan = codeEl.querySelector('span');
    if (firstSpan && firstSpan.textContent.trim() === 'agent') return true;
    // Gemini: data-test-id="code-content" с командами агента
    if (codeEl.getAttribute('data-test-id') === 'code-content' && isAgentBody(text)) return true;
    return false;
  }

  function scanForAgentBlock() {
    // Стратегия 1: ищем <pre><code class="language-agent"> (Claude.ai)
    // Стратегия 2: ищем <code> у которого isAgentBlock (ChatGPT с разметкой)
    // Стратегия 3: ищем текстовые ноды "agent\n..." (ChatGPT без разметки)
    let found = null;
    let rawFromText = null;

    // Стратегия 1 и 2: через <pre>
    for (const pre of document.querySelectorAll('pre')) {
      const code = pre.querySelector('code');
      if (!code) continue;
      if (isAgentBlock(code)) found = code;
    }

    // Стратегия 3: Gemini — code[data-test-id="code-content"]
    if (!found) {
      for (const el of document.querySelectorAll('code[data-test-id="code-content"]')) {
        const t = extractCodeText(el);
        if (isAgentBody(t)) found = el;
      }
    }

    // Стратегия 4: текстовые ноды (ChatGPT рендерит без <pre> иногда)
    // Ищем последнюю текстовую ноду начинающуюся с "agent\n"
    if (!found) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while (node = walker.nextNode()) {
        const t = node.textContent;
        if (t.startsWith('agent\n') || t.startsWith('agent\r\n')) {
          rawFromText = t.replace(/^agent\r?\n?/, '').trim();
        }
      }
    }

    // Стратегия 5: текстовые ноды — блок команд без заголовка "agent"
    // ChatGPT иногда рендерит просто команды без слова agent
    if (!found && !rawFromText) {
      // Ищем <code> или <div> содержащий только команды агента
      for (const el of document.querySelectorAll('code, div.text-sm')) {
        const t = (el.innerText || el.textContent || '').trim();
        if (t.length > 10 && isAgentBody(t)) {
          rawFromText = t;
        }
      }
    }

    // Если нашли через текст — используем напрямую
    if (!found && !rawFromText) return;

    // Извлекаем текст
    let raw;
    if (rawFromText) {
      raw = rawFromText;
    } else {
      raw = extractCodeText(found);
      raw = raw.replace(/^agent\r?\n?/, '').trim();
    }

    if (!raw || raw === window.__aiAgentLastProcessedBlock) return;
    window.__aiAgentLastProcessedBlock = raw;

    console.log('[AI Agent] Found agent block:', JSON.stringify(raw.slice(0, 80)));

    const commands = parseAgentBlock(raw);
    if (commands.length === 0) {
      console.log('[AI Agent] No commands parsed from block');
      return false;
    }

    chrome.runtime.sendMessage({ type: 'AGENT_BLOCK_FOUND', commands }, () => {
      if (chrome.runtime.lastError) { /* sidepanel может быть закрыт */ }
    });
    return true; // сигнал что блок найден и отправлен
  }

  function parseAgentBlock(text) {
    const commands = [];
    const lines = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));

    for (const line of lines) {
      if (line === 'capture')        { commands.push({ action: 'capture' }); continue; }
      if (line === 'send')           { commands.push({ action: 'send' }); continue; }
      if (line === 'reload')         { commands.push({ action: 'reload' }); continue; }
      if (line === 'screenshot')     { commands.push({ action: 'screenshot' }); continue; }
      if (line === 'snapshot')       { commands.push({ action: 'snapshot' }); continue; }
      if (line === 'dialog: accept') { commands.push({ action: 'dialog_accept' }); continue; }
      if (line === 'dialog: dismiss'){ commands.push({ action: 'dialog_dismiss' }); continue; }

      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const cmd = line.substring(0, colonIdx).trim();
      const rest = line.substring(colonIdx + 1).trim();

      if (cmd === 'wait')     { const ms = parseInt(rest); commands.push({ action: 'wait', ms: Number.isFinite(ms) ? ms : 1000 }); continue; }
      if (cmd === 'click')    { commands.push({ action: 'click', selector: rest }); continue; }
      if (cmd === 'scroll')   { commands.push({ action: 'scroll', selector: rest }); continue; }
      if (cmd === 'wait_for') { commands.push({ action: 'wait_for', selector: rest }); continue; }
      if (cmd === 'check')    { commands.push({ action: 'check', selector: rest }); continue; }
      if (cmd === 'uncheck')  { commands.push({ action: 'uncheck', selector: rest }); continue; }
      if (cmd === 'get_text') { commands.push({ action: 'get_text', selector: rest }); continue; }
      if (cmd === 'eval')     { commands.push({ action: 'eval', value: rest }); continue; }
      if (cmd === 'count')    { commands.push({ action: 'count', selector: rest }); continue; }
      if (cmd === 'hover')    { commands.push({ action: 'hover', selector: rest }); continue; }
      if (cmd === 'get_attr') {
        const parts = rest.split(' ');
        commands.push({ action: 'get_attr', selector: parts[0], value: parts.slice(1).join(' ') }); continue;
      }
      if (cmd === 'assert')   {
        const idx = rest.indexOf(' contains ');
        if (idx !== -1) commands.push({ action: 'assert', selector: rest.slice(0,idx), value: rest.slice(idx+10) });
        continue;
      }

      if (cmd === 'type' || cmd === 'select') {
        const eqIdx = rest.indexOf('=');
        if (eqIdx !== -1) {
          commands.push({
            action: cmd,
            selector: rest.substring(0, eqIdx).trim(),
            value: rest.substring(eqIdx + 1).trim()
          });
        }
        continue;
      }

      if (cmd === 'dialog' && rest.startsWith('type =')) {
        commands.push({ action: 'dialog_type', value: rest.replace('type =', '').trim() });
        continue;
      }
    }
    return commands;
  }

  function buildSelector(el) {
    if (el.id) return `#${el.id}`;
    // Для contenteditable ищем ближайший уникальный атрибут
    const attrs = ['data-testid', 'aria-label', 'name', 'placeholder'];
    for (const attr of attrs) {
      const val = el.getAttribute(attr);
      if (val) return `[${attr}="${CSS.escape(val)}"]`;
    }
    // Fallback: tagName + позиция
    const tag = el.tagName.toLowerCase();
    const parent = el.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter(c => c.tagName === el.tagName);
      if (siblings.length === 1) return `${buildSelector(parent)} > ${tag}`;
      const idx = siblings.indexOf(el) + 1;
      return `${buildSelector(parent)} > ${tag}:nth-of-type(${idx})`;
    }
    return tag;
  }

  // Экспортируем сканер глобально — чтобы можно было вызвать из панели и из консоли
  window.__aiAgentScan = scanForAgentBlock;

  // MutationObserver с debounce — ждём 800мс после последней мутации
  // чтобы не срабатывать на каждый токен пока Claude печатает
  let debounceTimer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => scanForAgentBlock(), 800);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Первичный скан — на случай если блок уже в DOM при загрузке скрипта
  setTimeout(() => scanForAgentBlock(), 500);
})();
