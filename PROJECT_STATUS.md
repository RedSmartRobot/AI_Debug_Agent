# AI Debug Agent — Project Status & Continuation Guide
*For seamless handoff to a new chat session*

## What Was Built

A Chrome extension (Manifest V3) combining two tools:

1. **Debug Companion** — manual debug data collector (errors, network, localStorage, DOM snapshot, user actions). Popup UI with copy-to-clipboard for pasting into AI chat.

2. **AI Debug Agent** — semi-automated agent. AI writes command blocks in chat → extension parses them → executes on target page → sends results back to chat. Side Panel UI.

## Current Version: 2.4

Files: `background.js`, `chat_content.js`, `content.js`, `injected.js`, `sidepanel.html`, `sidepanel.js`, `mode_switch.js`, `popup.html`, `popup.js`, `chat_search.js`, `install.bat`, `manifest.json`

## What Works Well

- Full agent cycle: parse command → execute on app → capture → send to chat (Claude.ai)
- All commands: click, type, wait, scroll, reload, snapshot, get_text, eval, count, assert, capture, send with filters
- Debug Companion: console.error/warn/log, fetch, XHR, user actions, localStorage, sessionStorage
- Search in chat (chat_search.js injected on demand)
- Agent/Companion mode switch in Side Panel
- Auto-registration of chat input field on Activate
- Settings persistence via chrome.storage.local
- install.bat for semi-automated updates

## Open Problems (Priority Order)

### P1 — ChatGPT agent block parsing
ChatGPT renders `agent` blocks inconsistently:
- Sometimes `<pre><code>` with `<span>` per token + `<br>` (no class)
- Sometimes plain text nodes
- Sometimes `<code>` without `<pre>`
- The LAST block is often missed because older blocks also match

Current approach: 5 detection strategies in `scanForAgentBlock()`. Still fragile.

**Root cause:** ChatGPT doesn't add `class="language-agent"` and sometimes renders without any code markup. Need a more reliable heuristic or stable DOM attribute.

**Suggested approach for next session:** Ask ChatGPT directly (via agent) to examine its own DOM when rendering an agent block. Use `eval` on the ChatGPT tab (blocked by CSP) or use `get_text`/`snapshot` to find the structure.

### P2 — Gemini agent block parsing  
Selector `code[data-test-id="code-content"]` exists but untested with actual agent blocks.
`isAgentBody()` filter (min 2 lines, ends with "send") should work but needs live test.

### P3 — install.bat chrome://extensions/
`start chrome "chrome://extensions/"` is blocked. User must open manually.
Possible solution: Chrome Native Messaging host to reload extension programmatically.

### P4 — eval blocked by CSP on chat pages
ChatGPT, Gemini block `eval()` and `new Function()`. 
This means `eval:` command only works on the **app tab**, not on chat tabs.
Documented but not solved.

### P5 — Firefox port
~2-3h work. Main changes:
- `chrome.*` → `browser.*` (polyfill available)  
- `sidePanel` → `sidebar_action`
- Test on Firefox Developer Edition

## Key Architecture Decisions

### Why Side Panel (not popup)
Popup closes when user clicks elsewhere. Side Panel stays visible alongside chat.
Chrome 114+ required.

### Why background.js as coordinator
Content scripts can't communicate directly across tabs.
background.js routes messages between chat_content.js and content.js.

### Why chrome.storage.local (not session)
chrome.storage.session is inaccessible from content scripts (Chrome bug/design).
chrome.storage.local persists across extension restarts.

### Why MutationObserver + 800ms debounce
AI streams responses token by token, triggering many DOM mutations.
Without debounce, the same block is sent 5-10 times while AI is typing.

## File Descriptions

```
manifest.json     — MV3, permissions: activeTab, scripting, tabs, sidePanel, storage
background.js     — Service worker. Coordinator. Handles all cross-tab messaging.
                    executeCommand() runs in page context via scripting.executeScript
content.js        — Debug Companion data collector. Injected into ALL pages.
injected.js       — Main world injection. Patches console, fetch, XHR, history.
chat_content.js   — Injected into AI chat pages. Parses agent blocks, registers input.
sidepanel.html/js — Agent UI. Mode switch. Command runner. Log viewer.
mode_switch.js    — Agent/Companion mode switching (separate file due to CSP)
popup.html/js     — Debug Companion manual copy UI (classic popup)
chat_search.js    — Injected on-demand into chat tab. Full-text search with highlight.
install.bat       — Windows update script. Extracts ZIP, copies, opens extensions page.
```

## Continuation Checklist for Next Session

1. Load `ai-debug-agent-v2.4.zip` as context
2. Load `DEVELOPER_NOTES.md` as context  
3. Tell Claude: "Continue developing AI Debug Agent from v2.4. Read the notes."
4. First priority: fix ChatGPT block parsing (P1 above)
5. Test Gemini with live agent block
6. Consider: extract shared parser to `command_parser.js` (currently duplicated in chat_content.js and sidepanel.js)

## Suggested Approach for ChatGPT Parser Fix

Instead of heuristics, use a **marker approach**:
- I (Claude) add a unique HTML comment or data attribute in my agent block response
- chat_content.js looks for this marker
- More reliable than text pattern matching

Alternative: **timestamp approach**
- When `runCommands` finishes, store timestamp
- Next scan only considers blocks that appeared AFTER this timestamp
- Use MutationObserver record timestamps

