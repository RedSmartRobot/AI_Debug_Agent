# Chat Scanner V2 — Solution Notes

## Problem Summary

The Chrome extension "AI Debug Agent" needs to detect "agent command blocks" (fenced code blocks with language `agent`) across multiple AI chat platforms: Claude.ai, ChatGPT, Gemini, AI Studio, and DeepSeek. Each platform renders code blocks differently, and streaming responses cause incremental DOM mutations that make detection unreliable.

### Original Issues

| # | Problem | Root Cause |
|---|---------|------------|
| 1 | ChatGPT: last agent block missed | `querySelectorAll` iterates in document order; the code didn't reverse-iterate to find the LAST block. ChatGPT sometimes renders code without `<pre>` wrapper — only as `<code>` or even text nodes. |
| 2 | Gemini: `isAgentBody()` too strict/loose | Required ≥2 lines, last line must start with `send`, and all lines must match known commands. Valid single-command blocks (`capture`) were rejected. On the flip side, any text with known-command keywords could false-match. |
| 3 | No universal fallback | Each platform required a hand-coded strategy. Adding a new platform meant adding new strategies. |
| 4 | Streaming never scans | If ChatGPT streams without pausing for 800ms, the debounce keeps resetting and `scanForAgentBlock()` never fires. |

## What Was Changed

### 1. Scoring-Based Body Detection (`scoreAgentBody`)

**Before:** Rigid boolean check — all lines must start with a known command, minimum 2 lines, last line must be `send`.

**After:** Returns a confidence score object `{ score, total, ratio, isAgent }`. A block passes if:
- ≥1 command line AND ratio ≥0.5 (half the lines are commands), OR
- ≥2 command lines AND ratio ≥0.33 (tolerates blank lines/comments between commands)

This handles single-command blocks, blocks without `send` at the end, and blocks with interleaved blank lines — all real cases seen on Gemini and ChatGPT.

### 2. Reverse-DOM-Order Scanning

**Before:** `querySelectorAll('pre')` loop picked the FIRST matching element in document order, missing later blocks.

**After:** All candidate lists are iterated in reverse (`for (i = candidates.length - 1; i >= 0; i--)`). The first match found is the **last in DOM order**, which is always the most recent agent block in a conversation.

### 3. Platform Detection

Added `detectPlatform()` based on `location.hostname`, returning one of: `claude`, `chatgpt`, `gemini`, `deepseek`, `yuanbao`, or `unknown`. Platform-aware candidate selectors scope the search to chat message containers when possible:
- **ChatGPT:** limits search to `[data-message-author-role="assistant"]`
- **Claude:** targets `<article>` elements
- **Gemini:** looks for `model-response` or response containers

### 4. User-Assisted Teaching Mode (Ctrl+Shift+Click)

If automatic detection fails on a new or unusual platform, the user can **Ctrl+Shift+Click** on a chat message. The extension:
1. Walks up from the clicked element to find the message container
2. Builds a stable CSS selector path for the container and its inner code blocks
3. Detects the best text extraction strategy (innerText vs textContent, `\n` unescaping)
4. Saves the learned structure to `localStorage` per-platform
5. Uses this learned selector for all future scans on that site

This makes the extension extensible without code changes.

### 5. Streaming Safety Net

**Before:** MutationObserver debounce reset on every mutation; rapid streaming could prevent scanning indefinitely.

**After:** A 3-second maximum gap timer (`MAX_MUTATION_GAP = 3000`). If mutations continue for >3 seconds without a pause, a scan is forced anyway. This catches blocks during fast streaming.

### 6. Candidate Collection (`collectCandidates`)

Instead of multiple ad-hoc `querySelectorAll` loops scattered across strategies, all candidates are collected into one deduplicated list (via `WeakSet`) from:
- `pre > code` (standard Markdown)
- `code[data-test-id="code-content"]` (Gemini)
- Standalone `<code>` not inside `<pre>` (ChatGPT streaming)
- Divs with prose/markdown classes (ChatGPT)

### 7. Agent Block Detection (`isAgentBlock`)

Seven-layer detection cascade:
1. **Explicit class:** `language-agent` on the element
2. **Text prefix:** content starts with `agent\n`
3. **First-child span:** first child element text is `agent` (ChatGPT streaming pattern)
4. **Gemini data attr:** `data-test-id="code-content"` with agent-like body
5. **ChatGPT heuristics:** `<code>` elements in ChatGPT's message containers
6. **DeepSeek heuristics:** similar to ChatGPT
7. **Universal scoring:** score-based detection requiring higher confidence for unknown elements (score ≥2 for non-CODE elements, ≥1 for CODE/PRE children)

### 8. Text Node Fallback

As a last resort (only when no DOM elements match), a reverse-order text node TreeWalker checks for agent-like text nodes. This handles the ChatGPT edge case where the entire agent block is rendered as a single text node.

## Architecture Decisions

### Why scoring instead of strict rules?
Chat platforms mutate their DOM frequently. A strict rule that works today will break next week. Scoring allows the detector to recognize agent blocks even when the exact CSS classes or element structure changes, as long as the text content matches command patterns.

### Why localStorage instead of chrome.storage?
`chrome.storage.local` is async, adding complexity. `localStorage` is synchronous and sufficient for a simple selector string. The taught selector contains no sensitive data.

### Why not use `eval()`?
CSP (Content Security Policy) on all target platforms blocks `eval()`. All detection uses regex and string matching, no dynamic code execution.

### Why scan the entire body instead of just the last message?
During streaming, the "last message" container may not exist yet, or its DOM may be incomplete. Scanning the full body in reverse order catches blocks regardless of their container state.

## How to Add a New Platform

1. Add the platform name to the `detectPlatform()` hostname check
2. Optionally add platform-specific CSS selectors in `collectCandidates()`
3. Optionally add platform-specific heuristics in `isAgentBlock()`

If the platform renders agent blocks in a standard way (e.g., `<pre><code>` with `language-agent` class), no changes are needed — the universal scoring will detect them automatically.

The user can also use **Ctrl+Shift+Click** on any new platform to teach the extension without writing code.
