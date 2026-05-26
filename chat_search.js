// chat_search.js — инжектируется в страницу чата для поиска по истории
(function() {
  if (document.getElementById('__ai_agent_search')) {
    document.getElementById('__ai_agent_search').remove();
    return;
  }

  const ui = document.createElement('div');
  ui.id = '__ai_agent_search';
  ui.style.cssText = `
    position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
    z-index: 999999; background: #1a1d27; border: 1px solid #2e3352;
    border-radius: 12px; padding: 12px 16px; display: flex; gap: 8px;
    align-items: center; box-shadow: 0 8px 32px rgba(0,0,0,0.5);
    font-family: system-ui, sans-serif; min-width: 400px;
  `;

  ui.innerHTML = `
    <input id="__search_input" placeholder="Search in chat..." style="
      flex:1; background:#22263a; border:1px solid #2e3352; color:#e8eaf6;
      border-radius:8px; padding:8px 12px; font-size:13px; outline:none;
    ">
    <span id="__search_count" style="color:#8b92b8;font-size:12px;white-space:nowrap"></span>
    <button id="__search_prev" style="background:#22263a;border:1px solid #2e3352;color:#e8eaf6;border-radius:6px;padding:6px 10px;cursor:pointer">↑</button>
    <button id="__search_next" style="background:#22263a;border:1px solid #2e3352;color:#e8eaf6;border-radius:6px;padding:6px 10px;cursor:pointer">↓</button>
    <button id="__search_close" style="background:transparent;border:none;color:#8b92b8;font-size:16px;cursor:pointer;padding:4px">✕</button>
  `;
  document.body.appendChild(ui);

  let matches = [];
  let currentIdx = -1;
  const HIGHLIGHT_COLOR = 'rgba(108,99,255,0.35)';
  const CURRENT_COLOR = 'rgba(108,99,255,0.7)';

  function clearHighlights() {
    document.querySelectorAll('.__search_hl').forEach(el => {
      el.outerHTML = el.textContent;
    });
    matches = [];
    currentIdx = -1;
  }

  function search(query) {
    clearHighlights();
    if (!query.trim()) { updateCount(); return; }

    // Ищем в сообщениях
    const msgContainers = document.querySelectorAll(
      '.font-claude-response, [data-message-author-role]'
    );

    const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');

    msgContainers.forEach(msg => {
      // Ищем текстовые ноды рекурсивно
      const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT, {
        acceptNode: n => n.parentElement.closest('script,style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
      });
      const textNodes = [];
      let node;
      while (node = walker.nextNode()) textNodes.push(node);

      textNodes.forEach(tn => {
        if (!tn.textContent.match(re)) return;
        const span = document.createElement('span');
        span.innerHTML = tn.textContent.replace(re, m =>
          `<mark class="__search_hl" style="background:${HIGHLIGHT_COLOR};border-radius:2px;padding:0 1px">${m}</mark>`
        );
        tn.parentNode.replaceChild(span, tn);
        span.querySelectorAll('.__search_hl').forEach(hl => matches.push(hl));
      });
    });

    updateCount();
    if (matches.length > 0) navigateTo(0);
  }

  function navigateTo(idx) {
    if (matches.length === 0) return;
    if (currentIdx >= 0 && currentIdx < matches.length) {
      matches[currentIdx].style.background = HIGHLIGHT_COLOR;
    }
    currentIdx = (idx + matches.length) % matches.length;
    matches[currentIdx].style.background = CURRENT_COLOR;
    matches[currentIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateCount();
  }

  function updateCount() {
    const c = document.getElementById('__search_count');
    if (c) c.textContent = matches.length > 0 ? `${currentIdx + 1} / ${matches.length}` : matches.length === 0 && document.getElementById('__search_input').value ? 'Not found' : '';
  }

  const input = document.getElementById('__search_input');
  input.focus();

  let debounce;
  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => search(input.value), 300);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') navigateTo(e.shiftKey ? currentIdx - 1 : currentIdx + 1);
    if (e.key === 'Escape') document.getElementById('__search_close').click();
  });

  document.getElementById('__search_prev').addEventListener('click', () => navigateTo(currentIdx - 1));
  document.getElementById('__search_next').addEventListener('click', () => navigateTo(currentIdx + 1));
  document.getElementById('__search_close').addEventListener('click', () => {
    clearHighlights();
    ui.remove();
  });
})();
