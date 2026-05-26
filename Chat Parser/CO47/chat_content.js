// chat_content.js — инжектируется в страницы чатов
// (Claude.ai, ChatGPT, Gemini, AI Studio, DeepSeek)
// Следит за появлением agent-блоков и регистрирует поле ввода

(function() {
  if (window.__aiAgentChatContentLoaded) return;
  window.__aiAgentChatContentLoaded = true;

  // ── Известные команды агента ─────────────────────────────────────────────
  // Используются и для isAgentBody, и для fallback-парсера plain-text
  const KNOWN_CMDS = [
    'click','wait','capture','send','snapshot','reload',
    'get_text','eval','scroll','type','select','assert',
    'hover','count','get_attr','wait_for','check','uncheck',
    'screenshot','dialog'
  ];
  // Регекс: строка начинается со слова-команды, за которым ":" / пробел / конец строки
  const CMD_LINE_RE = new RegExp(
    '^(?:' + KNOWN_CMDS.join('|') + ')(?:\\s*:|\\s|$)'
  );

  // ── Регистрация поля ввода по клику ──────────────────────────────────────
  // Храним флаг в памяти — chrome.storage.session недоступен в content script
  let inputRegistered = false;

  document.addEventListener('click', (e) => {
    // Shift+Click → регистрация контейнера чат-сообщений
    // (опциональная "ручная подсказка" для скана; см. notes)
    if (e.shiftKey) {
      registerChatContainer(e.target);
      return;
    }
    if (inputRegistered) return;

    // Ищем contenteditable у самого элемента или у предков
    // (Claude.ai рендерит p/span внутри div[contenteditable])
    let el = e.target;
    let inputEl = null;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      inputEl = el;
    } else {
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

    const selector = buildSelector(inputEl);
    chrome.runtime.sendMessage({
      type: 'REGISTER_CHAT_INPUT',
      selector
    }, () => {
      if (chrome.runtime.lastError) return;
      inputRegistered = true;
      showFlash('✅ Agent: chat input registered');
    });
  }, { capture: true });

  function showFlash(text, bg) {
    const flash = document.createElement('div');
    flash.textContent = text;
    Object.assign(flash.style, {
      position: 'fixed', bottom: '80px', right: '24px', zIndex: '999999',
      background: bg || '#4f46e5', color: '#fff', padding: '8px 14px',
      borderRadius: '8px', fontSize: '13px', fontFamily: 'system-ui',
      boxShadow: '0 4px 12px rgba(0,0,0,0.2)', transition: 'opacity 0.4s'
    });
    document.body.appendChild(flash);
    setTimeout(() => { flash.style.opacity = '0'; }, 1800);
    setTimeout(() => { flash.remove(); }, 2300);
  }

  // ── Опционально: ручная регистрация контейнера чат-сообщений ─────────────
  // Если автоскан даёт ложные срабатывания на каком-то сайте, пользователь
  // может Shift+Click по сообщению чата — и мы запомним ближайший
  // "message-like" контейнер, ограничив поиск только им.
  function registerChatContainer(target) {
    let cur = target;
    let container = null;
    for (let i = 0; i < 12 && cur; i++) {
      if (cur.nodeType === 1) {
        const cls = (cur.className && typeof cur.className === 'string') ? cur.className : '';
        if (cur.hasAttribute && (
            cur.hasAttribute('data-message-author-role') ||
            cur.hasAttribute('data-message-id') ||
            cur.getAttribute('role') === 'article' ||
            /message|response|turn|conversation|markdown|prose/i.test(cls)
        )) {
          container = cur;
          break;
        }
      }
      cur = cur.parentElement;
    }
    if (!container) container = target.parentElement || target;
    // Поднимаемся ещё на 1 шаг — берём родителя сообщения,
    // чтобы в скоупе были ВСЕ сообщения, а не только это одно
    const scope = container.parentElement || container;
    const selector = buildSelector(scope);
    window.__aiAgentChatScope = selector;
    showFlash('🎯 Agent: chat scope registered', '#0ea5e9');
    console.log('[AI Agent] Chat scope registered:', selector);
  }

  // ── Наблюдатель за agent-блоками ─────────────────────────────────────────
  // window-переменная — чтобы Service Worker мог читать состояние через
  // chrome.scripting.executeScript
  if (!window.__aiAgentLastProcessedBlock) window.__aiAgentLastProcessedBlock = '';
  Object.defineProperty(window, '__aiAgentLastProcessedBlock', {
    get: () => window.__aiAgentLastProcessedBlockVal || '',
    set: (v) => { window.__aiAgentLastProcessedBlockVal = v; },
    configurable: true
  });

  // ── Извлечение текста из произвольного элемента ──────────────────────────
  // Универсально работает для:
  //   Claude.ai: <pre><code class="language-agent"> с реальными \n
  //   ChatGPT:   <code class="hljs language-agent"> с токенами в <span>,
  //              разделёнными переводами строк в исходнике
  //   Gemini/AIS: <code data-test-id="code-content"> с <span> + <br>
  //   DeepSeek:  <pre><code> с реальными \n
  function extractCodeText(el) {
    if (!el) return '';
    // innerText учитывает <br>, display:block у span'ов и переводы строк
    // в исходнике HTML; textContent — только текст
    let text = el.innerText || el.textContent || '';
    // Нормализуем переводы строк
    text = text.replace(/\r\n?/g, '\n');
    // Edge case Claude.ai: иногда textContent возвращает буквальные "\n"
    // (два символа: backslash + n) вместо реальных переводов строк.
    // Преобразуем только если реальных переводов нет вовсе.
    if (!text.includes('\n') && text.includes('\\n')) {
      text = text.replace(/\\n/g, '\n');
    }
    return text.trim();
  }

  // ── Проверка: текст является телом agent-блока? ──────────────────────────
  // Тело — это набор команд БЕЗ заголовка "agent".
  // Жёсткие требования:
  //   - все непустые строки начинаются с известной команды
  //   - последняя строка начинается с "send"
  // Это надёжный филтр от ложных срабатываний на пояснительном тексте.
  function isAgentBody(text) {
    if (!text || text.length < 4) return false;
    const lines = text
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#'));
    if (lines.length < 1) return false;
    // Последняя значимая строка должна быть "send" (с аргументами или без)
    const last = lines[lines.length - 1];
    if (!/^send(?:\s*:|\s|$)/.test(last)) return false;
    // Все строки должны быть известными командами
    for (const line of lines) {
      if (!CMD_LINE_RE.test(line)) return false;
    }
    return true;
  }

  // ── Извлечение тела agent-блока из произвольного текста ──────────────────
  // Возвращает нормализованное тело или null.
  // Принимает как "agent\nclick: x\nsend", так и "click: x\nsend".
  function extractAgentBody(text) {
    if (!text) return null;
    let t = text.trim();
    // Срезаем опциональный заголовок "agent" (и markdown-fence ```agent)
    t = t.replace(/^```\s*agent\s*\n/i, '');
    t = t.replace(/\n```\s*$/i, '');
    if (/^agent\s*\n/i.test(t)) {
      t = t.replace(/^agent\s*\n/i, '').trim();
    }
    return isAgentBody(t) ? t : null;
  }

  // ── Сбор всех candidate-элементов, потенциально содержащих код ───────────
  // Возвращает массив в порядке документа без дублей.
  function collectCodeElements(root) {
    root = root || document;
    const set = new Set();

    // 1. <code> — наиболее специфичный контейнер кода.
    //    Покрывает Claude (<pre><code class="language-agent">),
    //    ChatGPT (<code class="hljs language-agent">),
    //    Gemini/AIS (<code data-test-id="code-content">),
    //    DeepSeek (<pre><code>).
    for (const el of root.querySelectorAll('code')) set.add(el);

    // 2. <pre> без вложенного <code> — на случай нестандартной разметки
    for (const pre of root.querySelectorAll('pre')) {
      if (!pre.querySelector('code')) set.add(pre);
    }

    // 3. Элементы с классами подсветки синтаксиса (hljs, prism и т.п.) —
    //    на случай если сайт оборачивает код не в <code>, а в <div>/<span>
    for (const el of root.querySelectorAll(
      '[class*="hljs"], [class*="language-agent"], [class*="code-block"]'
    )) set.add(el);

    // 4. Явная разметка Gemini/AI Studio (на случай если data-test-id
    //    не на <code>, а на родительском контейнере)
    for (const el of root.querySelectorAll('[data-test-id="code-content"]')) {
      set.add(el);
    }

    // Сортируем по порядку документа
    const arr = Array.from(set);
    arr.sort((a, b) => {
      if (a === b) return 0;
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING)  return  1;
      return 0;
    });
    return arr;
  }

  // ── Fallback: поиск agent-блока в plain-text ─────────────────────────────
  // Нужен для случая ChatGPT-стриминга, когда блок временно рендерится
  // как голый текст без <pre>/<code> разметки. innerText всего <body>
  // содержит видимый текст с переводами строк.
  function findAgentBlockInText(text) {
    if (!text) return null;
    const norm = text.replace(/\r\n?/g, '\n');
    let lastBody = null;
    let m;

    // Паттерн A: fenced markdown ```agent ... ```
    const reFenced = /```\s*agent\s*\n([\s\S]*?)\n```/g;
    while ((m = reFenced.exec(norm)) !== null) {
      const body = m[1].trim();
      if (isAgentBody(body)) lastBody = body;
    }

    // Паттерн B: "agent\n<команды>\nsend..." без fences
    const reHeader = /(?:^|\n)agent\s*\n((?:[^\n]+\n)*?[^\n]*\bsend\b[^\n]*)(?:\n|$)/g;
    while ((m = reHeader.exec(norm)) !== null) {
      const body = m[1].trim();
      if (isAgentBody(body)) lastBody = body;
    }

    if (lastBody) return lastBody;

    // Паттерн C (на крайний случай): последовательность строк, каждая из
    // которых начинается с известной команды, заканчивающаяся на send.
    // Сканируем построчно — берём ПОСЛЕДНИЙ такой блок.
    const lines = norm.split('\n');
    let blockStart = -1;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (CMD_LINE_RE.test(l)) {
        if (blockStart === -1) blockStart = i;
        if (/^send(?:\s*:|\s|$)/.test(l)) {
          const body = lines.slice(blockStart, i + 1)
            .map(s => s.trim()).filter(Boolean).join('\n');
          if (isAgentBody(body)) lastBody = body;
          blockStart = -1;
        }
      } else if (l === '' || l.startsWith('#')) {
        // пустые/комментарии не разрывают блок
      } else {
        blockStart = -1;
      }
    }
    return lastBody;
  }

  // ── Главный сканер ───────────────────────────────────────────────────────
  // Стратегия:
  //   1. Если зарегистрирован ручной scope (Shift+Click) — ищем сначала там
  //   2. Сканируем все code-like элементы документа в порядке DOM,
  //      берём ПОСЛЕДНЕЕ совпадение по isAgentBody (грамматика тела).
  //   3. Если ничего не нашли — fallback по plain-text всего <body>.
  function scanForAgentBlock() {
    let lastBody = null;

    // Шаг 1: scope, заданный пользователем (опционально)
    if (window.__aiAgentChatScope) {
      try {
        const scope = document.querySelector(window.__aiAgentChatScope);
        if (scope) {
          for (const el of collectCodeElements(scope)) {
            const body = extractAgentBody(extractCodeText(el));
            if (body) lastBody = body;
          }
        }
      } catch (_) { /* selector мог устареть */ }
    }

    // Шаг 2: глобальный обход по всем code-like элементам
    if (!lastBody) {
      for (const el of collectCodeElements(document)) {
        const body = extractAgentBody(extractCodeText(el));
        if (body) lastBody = body;
      }
    }

    // Шаг 3: fallback по plain-text всего документа
    if (!lastBody) {
      lastBody = findAgentBlockInText(document.body && document.body.innerText || '');
    }

    if (!lastBody) return false;
    if (lastBody === window.__aiAgentLastProcessedBlock) return false;
    window.__aiAgentLastProcessedBlock = lastBody;

    console.log('[AI Agent] Found agent block:',
      JSON.stringify(lastBody.slice(0, 120)));

    const commands = parseAgentBlock(lastBody);
    if (commands.length === 0) {
      console.log('[AI Agent] No commands parsed from block');
      return false;
    }

    chrome.runtime.sendMessage({ type: 'AGENT_BLOCK_FOUND', commands }, () => {
      if (chrome.runtime.lastError) { /* sidepanel может быть закрыт */ }
    });
    return true;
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
    if (el.id) return `#${CSS.escape(el.id)}`;
    const attrs = ['data-testid', 'data-test-id', 'aria-label', 'name', 'placeholder', 'data-message-id'];
    for (const attr of attrs) {
      const val = el.getAttribute && el.getAttribute(attr);
      if (val) return `[${attr}="${CSS.escape(val)}"]`;
    }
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

  // Экспортируем сканер глобально — чтобы можно было вызвать
  // из side-panel (через chrome.scripting.executeScript) и из консоли.
  window.__aiAgentScan = scanForAgentBlock;
  // Экспортируем helpers — удобно дебажить из консоли
  window.__aiAgentDebug = {
    extractCodeText, extractAgentBody, isAgentBody,
    collectCodeElements, findAgentBlockInText
  };

  // MutationObserver с debounce — ждём 800 мс после последней мутации,
  // чтобы не срабатывать на каждый токен пока модель печатает.
  // isAgentBody требует "send" в конце — пока его нет, скан вернёт false.
  let debounceTimer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => scanForAgentBlock(), 800);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  // Первичный скан — на случай если блок уже в DOM при загрузке скрипта
  setTimeout(() => scanForAgentBlock(), 500);
})();
