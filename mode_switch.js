// mode_switch.js — переключение режимов Agent/Companion
// Загружается после sidepanel.js

const AGENT_CARDS = ['app-tab-card','chat-card','status-card','commands-card','manual-card','log-card','footer-card'];
const COMPANION_CARDS = ['companion-card'];

function switchMode(mode) {
  const isAgent = mode === 'agent';
  const agentBtn = document.getElementById('mode-agent');
  const companionBtn = document.getElementById('mode-companion');
  const title = document.getElementById('mode-title');

  if (agentBtn) agentBtn.classList.toggle('active', isAgent);
  if (companionBtn) companionBtn.classList.toggle('active', !isAgent);
  if (title) title.textContent = isAgent ? 'AI Debug Agent' : 'Debug Companion';

  AGENT_CARDS.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = isAgent ? '' : 'none';
  });
  COMPANION_CARDS.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.style.display = isAgent ? 'none' : '';
      if (!isAgent && typeof loadCompanionData === 'function') {
        setTimeout(loadCompanionData, 200);
      }
    }
  });

  try { localStorage.setItem('agentMode', mode); } catch(e) {}
}

window.addEventListener('load', () => {
  // Вешаем обработчики на кнопки режима
  document.getElementById('mode-agent')?.addEventListener('click', () => switchMode('agent'));
  document.getElementById('mode-companion')?.addEventListener('click', () => switchMode('companion'));

  // Восстанавливаем сохранённый режим
  let saved = 'agent';
  try { saved = localStorage.getItem('agentMode') || 'agent'; } catch(e) {}
  switchMode(saved);
});
