# AI Agent — Chat content scanner notes

Audience: an AI coding assistant continuing this project. Written so you can
pick up the design without re-deriving it.

## Problem recap

The Chrome extension injects `chat_content.js` into AI chat pages
(Claude.ai, ChatGPT, Gemini, AI Studio, DeepSeek) and watches for
"agent command blocks" emitted by the model. A block is a fenced code
block whose language is `agent`, e.g.

```agent
click: button.submit
wait: 500
capture
send
```

Different products render the same markdown completely differently:

| Site            | Container                                                     |
| --------------- | ------------------------------------------------------------- |
| Claude.ai       | `<pre><code class="language-agent">`, real `\n` in textContent |
| ChatGPT         | `<pre><code class="hljs language-agent">` with one `<span>` per token; sometimes during streaming the block appears as bare text with no `<pre>` at all |
| Gemini / AI Studio | `<code data-test-id="code-content">` with `<span>` + `<br>` |
| DeepSeek        | `<pre><code>` (no language class), real `\n` in textContent   |

The previous implementation tried to identify blocks by structural
markers (the `language-agent` class, the `data-test-id` attribute, the
literal text starting with `agent\n`). That was fragile on every site
except Claude. It also frequently returned the **first** matching block
instead of the **last** one when several strategies fired.

CSP forbids `eval()` everywhere, so any dynamic-code trick is out.

## New design — grammar-first scanner

The single most reliable signal across all five sites is the **grammar
of the block body**: a list of lines, each starting with one of a known
set of commands (`click`, `wait`, `capture`, ...), the final line
starting with `send`. We treat that grammar as the source of truth and
treat DOM markers as hints only.

### Pipeline

`scanForAgentBlock()` runs in three steps; each subsequent step is a
fallback for the previous one. The function always keeps the **last**
match in document order (the loop overwrites `lastBody` on every hit).

1. **Optional user-defined scope.** If the user Shift+Clicked a chat
   message at some point, we recorded a CSS selector for the parent of
   that message in `window.__aiAgentChatScope`. We scan inside that
   subtree first. This is an escape hatch the user can use when the
   site DOM is so weird that the global scan misfires; it is **not
   required** for normal operation.

2. **Global code-element scan.** `collectCodeElements(root)` gathers a
   deduplicated, document-ordered list of all elements that *could*
   contain code:

   - every `<code>` (covers Claude, ChatGPT, Gemini/AIS, DeepSeek);
   - every `<pre>` that has no `<code>` child;
   - elements with classes matching `hljs`, `language-agent`,
     `code-block` (some sites wrap code in `<div>`/`<span>`);
   - elements with `data-test-id="code-content"` (Gemini/AI Studio).

   For each candidate we call `extractCodeText(el)` (see below) and
   then `extractAgentBody(text)`. The latter strips an optional
   `agent`/```` ```agent ```` header and asks `isAgentBody()` to
   validate the remaining text against the command grammar.

3. **Plain-text fallback.** `findAgentBlockInText(text)` is called with
   the entire `document.body.innerText`. It tries three patterns in
   order, keeping the last match each time:

   - ```` ```agent\n...\n``` ```` — fenced markdown rendered as text;
   - `agent\n...send` — header line without fences;
   - a free-floating run of lines where every line starts with a
     known command and the last is `send` — covers the ChatGPT
     streaming case where the block is briefly a plain paragraph.

   This fallback is only consulted when the structured scan returned
   nothing, so we never demote a real `<code>` match to a text match.

### `extractCodeText(el)`

`innerText` is preferred over `textContent` because it normalizes
`<br>` to `\n` and respects `display: block` on inner spans (important
for Gemini/AI Studio). We additionally:

- canonicalize line endings to `\n`;
- handle a Claude.ai edge case where `textContent` sometimes returns
  literal `\n` (backslash + n) instead of real newlines — but only if
  the string has no real newlines, so we never corrupt a command like
  `type: input = \n`.

### `isAgentBody(text)`

Tight grammar check. False positives here would cause the extension to
fire on prose mentioning command names, so we deliberately require:

- at least one non-empty, non-comment line;
- every non-empty, non-comment line matches `^cmd(\s*:|\s|$)` for a
  known `cmd` (built once into `CMD_LINE_RE`);
- the final such line starts with `send`.

The `send` terminator also doubles as a streaming guard: while the
model is still typing, the partial block has no `send` line yet and
the scanner returns `false`, so we don't fire on half-rendered blocks.

### "Last block" guarantee

All three steps iterate in document/text order and overwrite a single
`lastBody` variable. Whatever wins is by construction the last hit in
that pass. We don't fall through to a later step once an earlier step
has found something, so we never demote a later structured match to an
earlier text match.

## User-assisted registration (Shift+Click)

Plain click is unchanged: it walks up to a `contenteditable`/`textarea`
ancestor and posts `REGISTER_CHAT_INPUT` with a stable selector.

Shift+Click is new: it walks up to a "message-like" ancestor (anything
carrying `data-message-author-role`, `data-message-id`, `role=article`,
or a class matching `message|response|turn|conversation|markdown|prose`),
takes the parent of that, builds a selector, and stores it on
`window.__aiAgentChatScope`. The scanner consults that scope first.

This is intended as a manual escape hatch, not a required setup step.
The grammar-first scanner is supposed to work on all five sites without
any registration.

## What you can still tighten if needed

- If a new site renders agent blocks inside Shadow DOM, `querySelectorAll`
  on `document` will miss them. Add a recursive walker that also descends
  into `element.shadowRoot` if any `mode: 'open'` shadow roots appear.
- If a site streams the `send` keyword in a separate DOM mutation from
  the rest of the block, the 800 ms debounce should already cover it,
  but the debounce window can be raised.
- `CMD_LINE_RE` is built from `KNOWN_CMDS`. When you add a new command,
  add its keyword to that array — no other change needed.

## Debugging

The module exposes:

- `window.__aiAgentScan()` — run a scan manually from DevTools.
- `window.__aiAgentDebug` — `{ extractCodeText, extractAgentBody,
  isAgentBody, collectCodeElements, findAgentBlockInText }` for
  step-by-step inspection.
- `window.__aiAgentLastProcessedBlock` — the body text of the most
  recently dispatched block (used to suppress duplicates).

## Constraints reminder

- No `eval`, no `new Function`, no inline `<script>` — CSP blocks all
  of them on every target site.
- Content scripts can't use `chrome.storage.session`, so transient
  state (`inputRegistered`, `__aiAgentChatScope`,
  `__aiAgentLastProcessedBlockVal`) lives on `window`. The background
  worker reads it via `chrome.scripting.executeScript` when needed.
