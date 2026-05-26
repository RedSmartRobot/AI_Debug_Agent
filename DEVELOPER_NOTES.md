# AI Debug Agent — Developer Notes
*Lessons learned during development (May 2026)*

## Architecture

```
background.js (service worker) — coordinator between tabs
  ├── chat_content.js — injected into AI chat pages (Claude, ChatGPT, Gemini)
  │     Parses agent command blocks, registers chat input field
  ├── content.js — injected into target app pages
  │     Debug Companion: captures errors, network, actions
  ├── injected.js — injected into main world of target app
  │     Patches console.error/warn/log, fetch, XHR, history
  ├── sidepanel.html/js — Agent UI (Side Panel)
  ├── mode_switch.js — Agent/Companion mode switching
  ├── popup.html/js — Debug Companion manual copy UI
  └── chat_search.js — injected into chat for in-page search
```

## Critical Chrome Extension Gotchas

### storage
- `chrome.storage.session` is NOT accessible from content scripts → use `chrome.storage.local`
- Service worker loses all in-memory state on restart → always restore from `chrome.storage.local` on startup
- Pattern: restore state in `chrome.runtime.onMessage` handler top, not just at startup

### messaging
- `sendResponse` requires `return true` for async handlers — but ONLY for async ones
- Using `return true` unconditionally causes message channel to hang for unhandled message types
- Fix: `return true` only inside the branch that handles the message
- Add `return;` after each synchronous `sendResponse` to stop the if-chain

### scripting
- Tabs open before extension install don't get content scripts → inject manually via `chrome.scripting.executeScript`
- After injecting, always verify with a second `executeScript` that checks a flag variable (`window.__loaded`)
- To force reload of cached script: set `window.__flag = false` before reinjecting
- `chrome.scripting.executeScript` with `files:[]` on `chrome-extension://` pages fails silently

### screenshots
- `captureVisibleTab` requires target tab to be ACTIVE in its window → causes visible tab flicker
- Solution: only call on explicit user request (📷 button), never automatically
- For silent screenshots: Chrome Offscreen API (MV3, complex) or accept the flicker

### console interception
- `console.error` interception always shows in `chrome://extensions/` error log — unavoidable
- `setTimeout(0)` reduces stack trace pollution vs `queueMicrotask` (which still shows)
- Using `new Function()` instead of `eval()` for dynamic JS — avoids some CSP issues but not all

### Side Panel
- Side Panel JS runs in isolated context — `chrome.runtime.onMessage` receives from background only
- Inline `<script>` tags in extension HTML are blocked by CSP → use external `.js` files
- `switchMode()` must run after all JS loaded → put in `window.onload`, not `DOMContentLoaded`
- Mode switching: assign `id` to each card, show/hide by ID in JS

## Chat Platform DOM Structure (as of May 2026)

### Claude.ai
- Agent blocks: `<pre><code class="language-agent">commands</code></pre>`
- Chat input: `[data-testid="chat-input"]` (contenteditable div)
- Assistant messages: `.font-claude-response`
- Text in code blocks: real `\n` characters

### ChatGPT
- Agent blocks: `<pre><code>` with `<span>` per token + `<br>` for newlines (NO class!)
- Sometimes renders without `<pre>` at all — plain text or `<code>` without wrapper
- Chat input: `textarea.wcDTda_fallbackTextarea` (class may change!)
- Assistant messages: `[data-message-author-role="assistant"]` — but NOT on all messages
- Text extraction: use `innerText` not `textContent` (handles `<br>` as newlines)
- CSP blocks `eval()` and `new Function()` — no dynamic JS execution possible

### Gemini
- Agent blocks: `code[data-test-id="code-content"]` (stable attribute)
- Chat input: `div[contenteditable][class*="ProseMirror"]` or `rich-textarea`
- NOT tested thoroughly yet

### AI Studio (Google)
- Uses cross-origin iframes → `chrome.scripting` CANNOT inject
- Out of scope for current version

## Agent Block Parsing — Current Strategy

```javascript
// Priority order (chat_content.js scanForAgentBlock):
// 1. <pre><code class="language-agent">  — Claude.ai
// 2. isAgentBlock(<code>)               — ChatGPT with markup
// 3. code[data-test-id="code-content"]  — Gemini
// 4. TextNode starting with "agent\n"  — ChatGPT plain text
// 5. <code>/<div> where isAgentBody()  — ChatGPT no wrapper

// isAgentBody() criteria:
// - min 2 lines, min 10 chars
// - last line starts with "send"
// - every line starts with a known command
```

**Known issue:** ChatGPT sometimes renders the last agent block without `<pre>` wrapper,
making it hard to distinguish from surrounding text. The `isAgentBody()` filter with
"must end with send" helps but is fragile.

## Install/Update Flow

```
install.bat (Windows):
  1. Find newest ai-debug-agent*.zip in Downloads
  2. Extract to %TEMP%\aidebug_XXXX via PowerShell
  3. Find manifest.json to get source dir (PowerShell, not for/r)
  4. robocopy source → install folder
  5. Open chrome://extensions/ (manual reload required — Chrome blocks programmatic access)
```

**Note:** `start chrome "chrome://extensions/"` is blocked by Chrome security policy.
User must press ↺ manually in chrome://extensions/.

## Commands Reference

| Command | Syntax | Notes |
|---------|--------|-------|
| click | `click: <selector>` | Supports ARIA roles |
| type | `type: <selector> = <value>` | Uses React native setter |
| select | `select: <selector> = <value>` | `<select>` elements |
| check/uncheck | `check: <selector>` | Supports aria-checked |
| wait | `wait: <ms>` | `wait: 0` works correctly |
| wait_for | `wait_for: <selector>` | Timeout 5s |
| scroll | `scroll: <selector>` | scrollIntoView |
| hover | `hover: <selector>` | mouseover/mouseenter |
| reload | `reload` | Waits for load event |
| snapshot | `snapshot` | Buttons, links, inputs, headings, li |
| get_text | `get_text: <selector>` | Up to 5000 chars |
| eval | `eval: <js>` | Blocked by CSP on chat pages; works on app pages |
| count | `count: <selector>` | Returns element count |
| get_attr | `get_attr: <selector> <attr>` | |
| assert | `assert: <selector> contains <text>` | Returns PASS/FAIL |
| capture | `capture` | Debug Companion data |
| send | `send` or `send: errors,network` | Filters: errors,network,actions,storage,snapshot |
| screenshot | `screenshot` | Requires tab switch — visible flicker |
| dialog: accept | `dialog: accept` | Native alert/confirm |
| dialog: dismiss | `dialog: dismiss` | |

## Known Issues / TODO

1. **ChatGPT last block detection** — fragile, needs better heuristic or stable selector
2. **Gemini** — untested with actual agent blocks
3. **AI Studio** — blocked by cross-origin iframe
4. **eval on chat pages** — blocked by CSP, no workaround
5. **chrome://extensions/ automation** — blocked by Chrome
6. **Tab flicker on screenshot** — use Offscreen API or remove feature
7. **install.bat** — robocopy works but xcopy path bug persists in fallback
8. **Firefox** — not implemented, ~2-3h work (browser.* API + sidePanel → sidebar_action)

## Prompts for AI Systems

### System prompt for AI to use agent blocks:
```
You are working with a browser extension called AI Debug Agent.
When asked to interact with a web app, respond with a fenced code block
using the language identifier "agent". Always end with "send" or "capture".

Example:
```agent
click: button.submit
wait: 500
capture
send
```

Available commands: click, wait, wait_for, type, select, check, uncheck,
scroll, hover, reload, snapshot, get_text, eval, count, get_attr, assert,
capture, send, send: <filter>, screenshot, dialog: accept/dismiss.

The extension executes these and returns results automatically.
Always wait for results before proceeding.
```
