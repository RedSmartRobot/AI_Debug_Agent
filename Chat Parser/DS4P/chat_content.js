// chat_content.js — injected into chat pages (Claude.ai, ChatGPT, Gemini, AI Studio, DeepSeek)
// Watches for agent command blocks and registers the chat input field.
// V2: universal scanner with scoring, reverse-DOM order, platform detection, user-assisted teaching.

(function() {
  if (window.__aiAgentChatContentLoaded) return;
  window.__aiAgentChatContentLoaded = true;

  // ── Platform detection ────────────────────────────────────────────────────
  const HOST = location.hostname || '';
  const PLATFORM = (function detectPlatform() {
    if (HOST.includes('claude.ai'))             return 'claude';
    if (HOST.includes('chatgpt.com'))           return 'chatgpt';
    if (HOST.includes('chat.openai.com'))       return 'chatgpt';
    if (HOST.includes('gemini.google.com'))     return 'gemini';
    if (HOST.includes('aistudio.google.com'))   return 'gemini';   // shares Gemini code blocks
    if (HOST.includes('chat.deepseek.com'))     return 'deepseek';
    if (HOST.includes('yuanbao.tencent.com'))   return 'yuanbao';
    return 'unknown';
  })();

  console.log('[AI Agent] Platform detected:', PLATFORM);

  // ── Known agent commands (used for scoring, not eval) ─────────────────────
  var AGENT_COMMANDS = [
    'click','wait','capture','send','snapshot','reload',
    'get_text','eval','scroll','type','select','assert',
    'hover','count','get_attr','wait_for','check','uncheck',
    'screenshot','dialog','press','navigate','extract'
  ];
  var AGENT_CMD_RE = new RegExp('^(' + AGENT_COMMANDS.join('|') + ')(?:$|:|\\s)', 'i');

  // ── State ─────────────────────────────────────────────────────────────────
  var inputRegistered = false;
  var userTaughtSelector = null;  // selector learned via user click

  // Load any previously taught selector from localStorage (sync, no CSP issue)
  try {
    var taughtKey = '__aiAgentTaughtSelector_' + PLATFORM;
    var stored = localStorage.getItem(taughtKey);
    if (stored) {
      var parsed = JSON.parse(stored);
      if (parsed && parsed.container && parsed.block) {
        userTaughtSelector = parsed;
        console.log('[AI Agent] Loaded taught selector for', PLATFORM, parsed);
      }
    }
  } catch(e) { /* localStorage may be blocked */ }

  // ── Input field registration on click ─────────────────────────────────────
  document.addEventListener('click', function(e) {
    // Ctrl+Shift+Click = teach mode — record chat message DOM structure
    if (e.ctrlKey && e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      teachChatStructure(e.target);
      return;
    }

    if (inputRegistered) return;

    var el = e.target;
    var inputEl = null;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      inputEl = el;
    } else {
      var cur = el;
      for (var i = 0; i < 8; i++) {
        if (!cur) break;
        if (cur.getAttribute && cur.getAttribute('contenteditable') === 'true') {
          inputEl = cur;
          break;
        }
        cur = cur.parentElement;
      }
    }
    if (!inputEl) return;

    var selector = buildSelector(inputEl);
    chrome.runtime.sendMessage({
      type: 'REGISTER_CHAT_INPUT',
      selector: selector,
      platform: PLATFORM
    }, function() {
      if (chrome.runtime.lastError) return;
      inputRegistered = true;
      showFlash('✅ Agent: chat input registered');
    });
  }, { capture: true });

  // ── Teach mode: user Ctrl+Shift+Clicks on a chat message or code block ────
  function teachChatStructure(clickedEl) {
    // Walk up to find a message container (reasonable guess: <article>, <div> with role, etc.)
    var msgContainer = findChatMessageContainer(clickedEl);
    if (!msgContainer) {
      showFlash('⚠️ Could not detect chat message container. Try clicking closer to the message text.');
      return;
    }

    // Try to find code blocks inside the message container
    var codeBlocks = msgContainer.querySelectorAll('pre code, code[data-test-id], code');
    var blockSelector = null;
    var extractionHint = 'textContent';

    if (codeBlocks.length > 0) {
      // Try to build a stable selector from the closest code block
      var block = codeBlocks[0];
      blockSelector = buildRelativeSelector(msgContainer, block);
      // Detect if innerText would be better (e.g., ChatGPT uses <br> inside code)
      if (block.querySelector('br') || block.querySelector('span')) {
        extractionHint = 'innerText';
      }
      // Detect if we need \n normalization (Claude)
      var sample = block.innerText || block.textContent || '';
      if (sample.indexOf('\\n') !== -1 && sample.indexOf('\n') === -1) {
        extractionHint = 'innerText+unescape_n';
      }
    }

    var taught = {
      platform: PLATFORM,
      container: buildSelector(msgContainer),
      block: blockSelector || 'code, pre code',
      extraction: extractionHint,
      taughtAt: Date.now()
    };

    userTaughtSelector = taught;
    try {
      localStorage.setItem(taughtKey, JSON.stringify(taught));
    } catch(e) {}

    showFlash('✅ Agent: chat structure learned for ' + PLATFORM +
      '\nContainer: ' + taught.container.slice(0, 60) +
      (taught.block ? '\nBlock: ' + taught.block.slice(0, 60) : ''));
    console.log('[AI Agent] Taught structure:', taught);

    // Re-scan immediately with new knowledge
    setTimeout(function() { scanForAgentBlock(); }, 300);
  }

  function findChatMessageContainer(el) {
    var cur = el;
    var maxDepth = 12;
    while (cur && maxDepth-- > 0) {
      if (!cur || cur === document.body || cur === document.documentElement) break;
      // Heuristics for chat message containers
      var role = cur.getAttribute ? cur.getAttribute('data-message-author-role') : null;
      if (role) return cur;  // ChatGPT
      var testid = cur.getAttribute ? cur.getAttribute('data-testid') : null;
      if (testid && /message|response|turn/i.test(testid)) return cur;
      if (cur.tagName === 'ARTICLE') {
        // Claude.ai uses <article> for messages
        var parent = cur.parentElement;
        if (parent && parent.querySelectorAll && parent.querySelectorAll('article').length >= 1) {
          return cur;
        }
      }
      // Gemini: look for response container
      if (cur.classList && cur.classList.contains('response-container')) return cur;
      if (cur.classList && /message|response|chat-turn/i.test(cur.className)) return cur;
      cur = cur.parentElement;
    }
    return el.closest('article, [role="listitem"], [data-message-id], [data-message-author-role]');
  }

  function buildRelativeSelector(ancestor, descendant) {
    // Build a selector path from ancestor to descendant
    if (!ancestor || !descendant) return null;
    if (ancestor === descendant) return null;
    var parts = [];
    var cur = descendant;
    while (cur && cur !== ancestor) {
      var tag = cur.tagName ? cur.tagName.toLowerCase() : '*';
      var part = tag;
      if (cur.id) { part = '#' + CSS.escape(cur.id); }
      else if (cur.className && typeof cur.className === 'string') {
        var cls = cur.className.trim().split(/\s+/)[0];
        if (cls && !/^(highlight|selected|active|focused|hover)/i.test(cls)) {
          part = tag + '.' + CSS.escape(cls);
        }
      }
      // Try data attributes
      if (part === tag) {
        var attrs = ['data-test-id', 'data-testid', 'data-code', 'data-language'];
        for (var a = 0; a < attrs.length; a++) {
          var val = cur.getAttribute(attrs[a]);
          if (val) { part = tag + '[' + attrs[a] + '="' + CSS.escape(val) + '"]'; break; }
        }
      }
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function showFlash(msg) {
    var flash = document.createElement('div');
    flash.textContent = msg;
    Object.assign(flash.style, {
      position: 'fixed', bottom: '80px', right: '24px', zIndex: '999999',
      background: '#4f46e5', color: '#fff', padding: '8px 14px',
      borderRadius: '8px', fontSize: '13px', fontFamily: 'system-ui',
      boxShadow: '0 4px 12px rgba(0,0,0,0.2)', transition: 'opacity 0.4s',
      whiteSpace: 'pre-line', maxWidth: '420px'
    });
    document.body.appendChild(flash);
    setTimeout(function() { flash.style.opacity = '0'; }, 2200);
    setTimeout(function() { flash.remove(); }, 2700);
  }

  // ── Agent block state ────────────────────────────────────────────────────
  if (!window.__aiAgentLastProcessedBlock) window.__aiAgentLastProcessedBlock = '';
  Object.defineProperty(window, '__aiAgentLastProcessedBlock', {
    get: function() { return window.__aiAgentLastProcessedBlockVal || ''; },
    set: function(v) { window.__aiAgentLastProcessedBlockVal = v; },
    configurable: true
  });

  // ── Text extraction ──────────────────────────────────────────────────────
  function extractText(el, hint) {
    if (!el) return '';
    hint = hint || 'auto';

    var text;
    if (hint === 'innerText+unescape_n') {
      text = (el.innerText || el.textContent || '');
      text = text.replace(/\\n/g, '\n');
    } else if (hint === 'innerText') {
      text = (el.innerText || el.textContent || '');
    } else {
      // Auto: try innerText first (handles <br>), fallback to textContent
      text = el.innerText;
      if (text === undefined || text === null) text = el.textContent || '';
      // If innerText produced literal \n strings, unescape them
      if (text.indexOf('\\n') !== -1 && text.indexOf('\n') === -1) {
        text = text.replace(/\\n/g, '\n');
      }
    }
    return text.trim();
  }

  // ── Scoring-based agent body detection ───────────────────────────────────
  function scoreAgentBody(text) {
    // Returns { score: number, total: number, ratio: number, isAgent: boolean }
    if (!text || text.length < 3) return { score: 0, total: 0, ratio: 0, isAgent: false };

    var rawLines = text.split(/\r?\n/);
    var lines = [];
    for (var i = 0; i < rawLines.length; i++) {
      var l = rawLines[i].trim();
      if (l && l.charAt(0) !== '#') lines.push(l);
    }
    if (lines.length === 0) return { score: 0, total: 0, ratio: 0, isAgent: false };

    var score = 0;
    for (var j = 0; j < lines.length; j++) {
      if (AGENT_CMD_RE.test(lines[j])) score++;
    }

    var ratio = score / lines.length;
    // Minimum: 1 command line, and ratio >= 0.5 (at least half of lines are commands)
    // OR: 2+ commands with ratio >= 0.33 (allows some non-command lines like blank or comments)
    var isAgent = (score >= 1 && ratio >= 0.5) || (score >= 2 && ratio >= 0.33);

    return { score: score, total: lines.length, ratio: ratio, isAgent: isAgent };
  }

  function isAgentBody(text) {
    return scoreAgentBody(text).isAgent;
  }

  // ── Agent block detection ────────────────────────────────────────────────
  function isAgentBlock(el) {
    var text = extractText(el);
    if (!text || text.length < 3) return false;

    // 1. Explicit language-agent marker (Claude.ai, standard Markdown)
    if (el.className && typeof el.className === 'string' && el.className.indexOf('language-agent') !== -1) {
      return true;
    }

    // 2. Text starts with "agent" line (fenced code block header)
    if (/^agent[\r\n]/.test(text)) return true;

    // 3. First child span/p element text is exactly "agent" (ChatGPT streaming)
    var firstChild = el.firstElementChild;
    if (firstChild) {
      var fcText = (firstChild.innerText || firstChild.textContent || '').trim();
      if (/^agent$/i.test(fcText)) return true;
    }
    // Also check first span anywhere in the element (shallower check)
    var firstSpan = el.querySelector(':scope > span:first-child, :scope > p:first-child > span:first-child');
    if (firstSpan && /^\s*agent\s*$/i.test(firstSpan.textContent || '')) return true;

    // 4. Gemini: data-test-id="code-content"
    if (el.getAttribute('data-test-id') === 'code-content') {
      // For Gemini, be lenient — accept any agent-like content
      var bodyText = text.replace(/^agent[\r\n]+/, '');
      var score = scoreAgentBody(bodyText);
      if (score.isAgent) return true;
      // Even if scoring fails, check if parent <pre> or surrounding structure suggests code block
      var parent = el.parentElement;
      if (parent && parent.tagName === 'PRE') return score.score >= 1;
    }

    // 5. Platform-specific heuristics for ChatGPT
    if (PLATFORM === 'chatgpt') {
      // ChatGPT sometimes puts agent blocks in <code> without <pre>
      if (el.tagName === 'CODE') {
        var body = text.replace(/^agent[\r\n]+/, '');
        if (scoreAgentBody(body).isAgent) return true;
      }
      // Check parent chain for markdown container classes
      var p = el.parentElement;
      if (p && p.tagName === 'PRE') return scoreAgentBody(text.replace(/^agent[\r\n]+/, '')).isAgent;
    }

    // 6. Platform-specific for DeepSeek (similar to ChatGPT but different DOM)
    if (PLATFORM === 'deepseek') {
      if (el.tagName === 'CODE') {
        return scoreAgentBody(text.replace(/^agent[\r\n]+/, '')).isAgent;
      }
    }

    // 7. Universal fallback: score-based detection
    // Require higher confidence for unknown elements
    var minScore = (el.tagName === 'CODE' || el.parentElement && el.parentElement.tagName === 'PRE') ? 1 : 2;
    var result = scoreAgentBody(text.replace(/^agent[\r\n]+/, ''));
    return result.isAgent && result.score >= minScore;
  }

  // ── Candidate collection ─────────────────────────────────────────────────
  function collectCandidates() {
    // Platform-specific container scope to limit search
    var scope = document.body;
    var containerSel = null;

    if (PLATFORM === 'chatgpt') {
      containerSel = '[data-message-author-role="assistant"]';
    } else if (PLATFORM === 'claude') {
      containerSel = 'article';  // Claude uses <article> for each message
    } else if (PLATFORM === 'gemini') {
      containerSel = 'model-response, .response-container, [data-test-id]';
    }

    // If user taught a specific container, use it
    if (userTaughtSelector && userTaughtSelector.container) {
      try {
        var taughtEl = document.querySelector(userTaughtSelector.container);
        if (taughtEl) scope = taughtEl;
      } catch(e) {}
    }

    var candidates = [];
    var seen = new WeakSet ? new WeakSet() : { _nodes: [] };

    function addIfNew(el) {
      if (!el) return;
      if (WeakSet) {
        if (seen.has(el)) return;
        seen.add(el);
      } else {
        var arr = seen._nodes;
        if (arr.indexOf(el) !== -1) return;
        arr.push(el);
      }
      candidates.push(el);
    }

    // Collect from main scope
    function collectIn(container) {
      // Standard code blocks
      var prese = container.querySelectorAll('pre');
      for (var i = 0; i < prese.length; i++) {
        var code = prese[i].querySelector('code');
        if (code) addIfNew(code);
      }

      // Gemini style
      var geminiCodes = container.querySelectorAll('code[data-test-id="code-content"]');
      for (var j = 0; j < geminiCodes.length; j++) {
        addIfNew(geminiCodes[j]);
      }

      // ChatGPT/DOM-based code blocks without <pre> wrapper
      var standaloneCodes = container.querySelectorAll('code');
      for (var k = 0; k < standaloneCodes.length; k++) {
        var c = standaloneCodes[k];
        // Don't re-add if already added via pre>code
        if (!c.parentElement || c.parentElement.tagName !== 'PRE') {
          addIfNew(c);
        }
      }

      // ChatGPT-specific: div with code-like styling (some versions)
      if (PLATFORM === 'chatgpt' || PLATFORM === 'unknown') {
        var proseDivs = container.querySelectorAll('div[class*="prose"], div[class*="markdown"], div[class*="message"]');
        for (var d = 0; d < proseDivs.length; d++) {
          var innerCodes = proseDivs[d].querySelectorAll('code');
          for (var ic = 0; ic < innerCodes.length; ic++) {
            addIfNew(innerCodes[ic]);
          }
        }
      }
    }

    // If we have a narrow scope, search only inside it.
    // But also search globally as fallback.
    if (scope !== document.body) {
      collectIn(scope);
    }
    collectIn(document.body);

    return candidates;
  }

  // ── Main scanner ─────────────────────────────────────────────────────────
  function scanForAgentBlock() {
    // Strategy A: User-taught selector (highest priority)
    if (userTaughtSelector) {
      try {
        var taughtContainers;
        if (userTaughtSelector.container) {
          taughtContainers = document.querySelectorAll(userTaughtSelector.container);
        } else {
          taughtContainers = [document.body];
        }
        for (var tc = taughtContainers.length - 1; tc >= 0; tc--) {
          var container = taughtContainers[tc];
          var blocksInContainer = container.querySelectorAll(userTaughtSelector.block || 'code, pre code');
          for (var tb = blocksInContainer.length - 1; tb >= 0; tb--) {
            var block = blocksInContainer[tb];
            var t = extractText(block, userTaughtSelector.extraction || 'auto');
            var bodyText = t.replace(/^agent[\r\n]+/, '');
            if (isAgentBody(bodyText)) {
              return processFoundBlock(bodyText, block);
            }
          }
        }
      } catch(e) {
        console.warn('[AI Agent] Taught selector failed:', e.message);
      }
    }

    // Strategy B: Collect all candidates and scan in reverse DOM order
    var candidates = collectCandidates();

    // If no candidates, try text-node walk on last assistant message
    if (candidates.length === 0 && PLATFORM === 'chatgpt') {
      var assistantMsgs = document.querySelectorAll('[data-message-author-role="assistant"]');
      if (assistantMsgs.length > 0) {
        var lastMsg = assistantMsgs[assistantMsgs.length - 1];
        var walker = document.createTreeWalker(lastMsg, NodeFilter.SHOW_TEXT);
        var textNodes = [];
        var node;
        while (node = walker.nextNode()) {
          if (node.textContent && node.textContent.trim().length > 5) {
            textNodes.push(node);
          }
        }
        for (var ti = textNodes.length - 1; ti >= 0; ti--) {
          var tn = textNodes[ti].textContent.trim();
          var body = tn.replace(/^agent[\r\n]+/, '');
          if (isAgentBody(body)) {
            return processFoundBlock(body, null);
          }
        }
      }
    }

    // Scan candidates in REVERSE order (last in DOM first)
    for (var i = candidates.length - 1; i >= 0; i--) {
      var el = candidates[i];
      if (isAgentBlock(el)) {
        var fullText = extractText(el);
        var body = fullText.replace(/^agent[\r\n]+/, '');
        return processFoundBlock(body, el);
      }
    }

    // Strategy C: Global text-node walk (expensive, last resort)
    var globalWalker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var allTextNodes = [];
    var tnode;
    while (tnode = globalWalker.nextNode()) {
      var nodeText = tnode.textContent;
      if (nodeText && nodeText.length > 10) {
        allTextNodes.push(tnode);
      }
    }
    for (var gi = allTextNodes.length - 1; gi >= 0; gi--) {
      var gText = allTextNodes[gi].textContent.trim();
      var gBody = gText.replace(/^agent[\r\n]+/, '');
      var sc = scoreAgentBody(gBody);
      if (sc.isAgent && sc.score >= 2) {
        return processFoundBlock(gBody, null);
      }
    }

    return false;
  }

  function processFoundBlock(raw, codeEl) {
    if (!raw || raw === window.__aiAgentLastProcessedBlock) return false;
    window.__aiAgentLastProcessedBlock = raw;

    console.log('[AI Agent] Found agent block (' + PLATFORM + '):',
      JSON.stringify(raw.slice(0, 120)));

    var commands = parseAgentBlock(raw);
    if (commands.length === 0) {
      console.log('[AI Agent] No commands parsed from block');
      return false;
    }

    chrome.runtime.sendMessage({
      type: 'AGENT_BLOCK_FOUND',
      commands: commands,
      platform: PLATFORM
    }, function() {
      if (chrome.runtime.lastError) { /* sidepanel may be closed */ }
    });
    return true;
  }

  // ── Command parser ───────────────────────────────────────────────────────
  function parseAgentBlock(text) {
    var commands = [];
    var rawLines = text.split('\n');
    var lines = [];
    for (var i = 0; i < rawLines.length; i++) {
      var l = rawLines[i].trim();
      if (l && l.charAt(0) !== '#') lines.push(l);
    }

    for (var j = 0; j < lines.length; j++) {
      var line = lines[j];

      // Simple commands (no arguments)
      var simpleCmds = {
        'capture': 'capture',
        'send': 'send',
        'reload': 'reload',
        'screenshot': 'screenshot',
        'snapshot': 'snapshot',
        'dialog: accept': 'dialog_accept',
        'dialog: dismiss': 'dialog_dismiss'
      };
      if (simpleCmds.hasOwnProperty(line)) {
        commands.push({ action: simpleCmds[line] });
        continue;
      }

      var colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;

      var cmd = line.substring(0, colonIdx).trim().toLowerCase();
      var rest = line.substring(colonIdx + 1).trim();

      switch (cmd) {
        case 'wait':
          var ms = parseInt(rest, 10);
          commands.push({ action: 'wait', ms: isFinite(ms) ? ms : 1000 });
          break;
        case 'click':
          commands.push({ action: 'click', selector: rest });
          break;
        case 'scroll':
          commands.push({ action: 'scroll', selector: rest });
          break;
        case 'wait_for':
          commands.push({ action: 'wait_for', selector: rest });
          break;
        case 'check':
          commands.push({ action: 'check', selector: rest });
          break;
        case 'uncheck':
          commands.push({ action: 'uncheck', selector: rest });
          break;
        case 'get_text':
          commands.push({ action: 'get_text', selector: rest });
          break;
        case 'eval':
          commands.push({ action: 'eval', value: rest });
          break;
        case 'count':
          commands.push({ action: 'count', selector: rest });
          break;
        case 'hover':
          commands.push({ action: 'hover', selector: rest });
          break;
        case 'press':
          commands.push({ action: 'press', value: rest });
          break;
        case 'navigate':
          commands.push({ action: 'navigate', value: rest });
          break;
        case 'extract':
          commands.push({ action: 'extract', selector: rest });
          break;
        case 'get_attr':
          var parts = rest.split(' ');
          commands.push({
            action: 'get_attr',
            selector: parts[0],
            value: parts.slice(1).join(' ')
          });
          break;
        case 'assert':
          var idx = rest.indexOf(' contains ');
          if (idx !== -1) {
            commands.push({
              action: 'assert',
              selector: rest.slice(0, idx),
              value: rest.slice(idx + 10)
            });
          }
          break;
        case 'type':
        case 'select':
          var eqIdx = rest.indexOf('=');
          if (eqIdx !== -1) {
            commands.push({
              action: cmd,
              selector: rest.substring(0, eqIdx).trim(),
              value: rest.substring(eqIdx + 1).trim()
            });
          }
          break;
        case 'dialog':
          if (rest.indexOf('type =') === 0) {
            commands.push({ action: 'dialog_type', value: rest.replace('type =', '').trim() });
          }
          break;
      }
    }
    return commands;
  }

  // ── CSS selector builder ─────────────────────────────────────────────────
  function buildSelector(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    var attrs = ['data-testid', 'aria-label', 'name', 'placeholder', 'data-id'];
    for (var a = 0; a < attrs.length; a++) {
      var val = el.getAttribute(attrs[a]);
      if (val) return '[' + attrs[a] + '="' + CSS.escape(val) + '"]';
    }
    var tag = el.tagName.toLowerCase();
    var parent = el.parentElement;
    if (parent) {
      var siblings = [];
      var children = parent.children;
      for (var c = 0; c < children.length; c++) {
        if (children[c].tagName === el.tagName) siblings.push(children[c]);
      }
      if (siblings.length === 1) return buildSelector(parent) + ' > ' + tag;
      var idx = siblings.indexOf(el) + 1;
      return buildSelector(parent) + ' > ' + tag + ':nth-of-type(' + idx + ')';
    }
    return tag;
  }

  // ── Public API ───────────────────────────────────────────────────────────
  window.__aiAgentScan = scanForAgentBlock;
  window.__aiAgentTeach = function(el) { teachChatStructure(el || document.activeElement); };
  window.__aiAgentGetPlatform = function() { return PLATFORM; };
  window.__aiAgentResetTaught = function() {
    userTaughtSelector = null;
    try { localStorage.removeItem(taughtKey); } catch(e) {}
    showFlash('🔄 Agent: taught structure reset');
  };

  // ── MutationObserver with smart debounce ─────────────────────────────────
  var debounceTimer = null;
  var lastMutationTime = 0;
  var MAX_MUTATION_GAP = 3000;  // max time to wait during streaming before forcing a scan

  function scheduleScan() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function() {
      debounceTimer = null;
      scanForAgentBlock();
    }, 800);
  }

  var observer = new MutationObserver(function() {
    lastMutationTime = Date.now();
    scheduleScan();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Safety net: if mutations keep streaming for too long, scan anyway
  setInterval(function() {
    if (debounceTimer && Date.now() - lastMutationTime > MAX_MUTATION_GAP) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
      scanForAgentBlock();
    }
  }, 1500);

  // Initial scan
  setTimeout(function() { scanForAgentBlock(); }, 500);
})();
