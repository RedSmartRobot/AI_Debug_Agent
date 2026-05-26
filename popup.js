document.addEventListener('DOMContentLoaded', () => {
  let allStates = [];

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const activeTab = tabs[0];
    if (!activeTab || !activeTab.id) return;

    chrome.webNavigation?.getAllFrames({ tabId: activeTab.id }, (frames) => {
      const targetFrames = frames || [{ frameId: 0 }];
      let pending = targetFrames.length;
      const frameResponses = [];
      let timeoutId = null;

      function finish() {
        // Исправлено: отменяем таймаут, чтобы не вызвать updateUI дважды
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        allStates = frameResponses;
        updateUI(allStates);
      }

      targetFrames.forEach(frame => {
        chrome.tabs.sendMessage(
          activeTab.id,
          { action: 'GET_STATE' },
          { frameId: frame.frameId },
          (response) => {
            // Исправлено: проверка lastError чтобы не получать молчаливых падений
            if (chrome.runtime.lastError) { /* фрейм не отвечает — игнорируем */ }
            if (response) frameResponses.push(response);
            pending--;
            if (pending <= 0) finish();
          }
        );
      });

      // Fallback: если часть фреймов не ответила в 600мс — показываем что есть
      timeoutId = setTimeout(() => {
        timeoutId = null;
        allStates = frameResponses;
        updateUI(allStates);
      }, 600);
    });
  });

  function updateUI(states) {
    if (states.length === 0) {
      document.getElementById('error-count').textContent = '!';
      document.getElementById('network-count').textContent = '!';
      document.getElementById('action-count').textContent = '!';
      document.getElementById('copy-btn').textContent = 'No data from page';
      return;
    }

    // Исправлено: считаем все типы консоли, не только 'error'
    const totalErrors = states.reduce((sum, s) =>
      sum + s.logs.filter(l => l.type === 'error' || l.type === 'console-error' || l.type === 'console-warn').length, 0);
    const totalNetwork = states.reduce((sum, s) =>
      sum + s.logs.filter(l => l.type === 'network').length, 0);
    const totalActions = states.reduce((sum, s) =>
      sum + s.actionHistory.length, 0);

    document.getElementById('error-count').textContent = totalErrors;
    document.getElementById('network-count').textContent = totalNetwork;
    document.getElementById('action-count').textContent = totalActions;
  }

  document.getElementById('copy-btn').addEventListener('click', async () => {
    if (allStates.length === 0) {
      alert('No data collected. Try refreshing the page.');
      return;
    }

    const incErrors   = document.getElementById('inc-errors').checked;
    const incNetwork  = document.getElementById('inc-network').checked;
    const incActions  = document.getElementById('inc-actions').checked;
    const incStorage  = document.getElementById('inc-storage').checked;
    const incSession  = document.getElementById('inc-session').checked;
    const incDom      = document.getElementById('inc-dom').checked;

    let markdownParts = [
      `## 🐞 AI Debug Context Report`,
      `**Time:** ${new Date().toISOString()}`,
      `**Browser:** ${allStates[0]?.userAgent || 'Unknown'}`,
      ``
    ];

    // Исправлено: сортировка по количеству логов вместо хардкода .run.app
    const sortedStates = [...allStates].sort((a, b) => b.logs.length - a.logs.length);

    sortedStates.forEach((state, index) => {
      const frameTitle = index === 0 ? `Main Frame` : `Frame ${index}`;

      markdownParts.push(`---`);
      markdownParts.push(`### 🖼️ ${frameTitle}`);
      markdownParts.push(`**URL:** ${state.url}`);
      markdownParts.push(`**Viewport:** ${state.viewport}`);

      const errorLogs   = state.logs.filter(l => l.type === 'error' || l.type === 'console-error');
      const warnLogs    = state.logs.filter(l => l.type === 'console-warn');
      const consoleLogs = state.logs.filter(l => l.type === 'console-log');
      const networkLogs = state.logs.filter(l => l.type === 'network');

      if (incErrors) {
        const allErrorLogs = [...errorLogs, ...warnLogs, ...consoleLogs];
        markdownParts.push(
          `#### 🔴 Errors & Console (${allErrorLogs.length})`,
          allErrorLogs.length === 0
            ? '_No errors._'
            : allErrorLogs.map(l => {
                const icon = l.type === 'error' || l.type === 'console-error' ? '🔴' : l.type === 'console-warn' ? '🟡' : '⚪';
                const details = l.details && Object.keys(l.details).length > 0
                  ? `\n\`\`\`json\n${JSON.stringify(l.details, null, 2)}\n\`\`\``
                  : '';
                return `- ${icon} **[${l.timestamp}]** ${l.message}${details}`;
              }).join('\n\n')
        );
      }

      if (incNetwork) {
        markdownParts.push(
          `#### 🌐 Network Issues (${networkLogs.length})`,
          networkLogs.length === 0
            ? '_No network issues._'
            : networkLogs.map(l =>
                `- **[${l.timestamp}]** ${l.message}`
              ).join('\n')
        );
      }

      if (incActions && state.actionHistory.length > 0) {
        markdownParts.push(
          `#### 🖱️ User Actions (${state.actionHistory.length})`,
          state.actionHistory.map(a => {
            const icon = a.kind === 'navigation' ? '🔗' : '🖱️';
            return `- ${icon} **[${a.time}]** ${a.action}`;
          }).join('\n')
        );
      }

      if (incStorage) {
        markdownParts.push(
          `#### 💾 localStorage`,
          `\`\`\`json\n${JSON.stringify(state.localStorage, null, 2)}\n\`\`\``
        );
      }

      if (incSession) {
        markdownParts.push(
          `#### 💾 sessionStorage`,
          `\`\`\`json\n${JSON.stringify(state.sessionStorage || {}, null, 2)}\n\`\`\``
        );
      }

      if (incDom) {
        markdownParts.push(
          `#### 🖥️ Simplified DOM`,
          `\`\`\`html\n${state.domSnapshot}\n\`\`\``
        );
      }

      markdownParts.push(``);
    });

    const markdown = markdownParts.join('\n');

    try {
      await navigator.clipboard.writeText(markdown);
      const btn = document.getElementById('copy-btn');
      btn.textContent = '✅ Copied to Clipboard!';
      btn.classList.add('copied');
      setTimeout(() => {
        btn.textContent = 'Copy Context for AI';
        btn.classList.remove('copied');
      }, 2500);
    } catch (err) {
      console.error('Failed to copy!', err);
      alert('Failed to copy. Try clicking the extension icon again.');
    }
  });

  // Кнопка очистки логов
  document.getElementById('clear-btn').addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs[0]?.id) return;
      chrome.tabs.sendMessage(tabs[0].id, { action: 'CLEAR_LOGS' }, () => {
        if (chrome.runtime.lastError) { /* ignore */ }
        allStates = [];
        document.getElementById('error-count').textContent = '0';
        document.getElementById('network-count').textContent = '0';
        document.getElementById('action-count').textContent = '0';
        const btn = document.getElementById('clear-btn');
        btn.textContent = 'Cleared!';
        setTimeout(() => { btn.textContent = 'Clear Logs'; }, 1500);
      });
    });
  });
});
