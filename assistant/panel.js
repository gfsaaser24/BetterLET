// The assistant panel: transcript, the tool loop, and settings.
import { renderMarkdown, escapeHTML, extractToolCall } from './util.js';
import { runTool, setGap } from './tools.js';
import * as store from './store.js';
import { estimate, format as formatTokens, sum as sumTokens } from './tokens.js';

const $ = (selector) => document.querySelector(selector);
const log = $('#log');

const empty = $('#empty');
const promptBox = $('#prompt');
const sendButton = $('#send');
const modelSelect = $('#model');
const modelQuick = $('#model-quick');
const customInput = $('#custom');

const SYSTEM = `You answer questions about LowEndTalk and LowEndSpirit from live forum data. Every tool is read only, and every result is returned whole.

## Tools
- read_page {}
  The thread open in this window. Its whole first post.
- read_thread {"id":224737}
  One thread: the link, the entire first post, who posted it, the date, and its token count.
- read_comments {"id":224737,"page":1}
  The comments of one thread, in order.
- list_threads {"category":"offers","page":1,"limit":30}
  Newest threads, or one category's. Each comes back whole, like read_thread.
- search_posts {"query":"2GB","days":7,"offers":true}
  Searches post bodies within a number of days. Set "offers":true for a deal question. The forum reads a space as two words, so if one spelling comes back empty try another: "2GB", "2 GB", "2048MB".
- read_user {"name":"someone"}
  One member, by name or by id: joined, last active, counts, roles, link.
- user_threads {"userId":273524}
  A member's threads.
- user_comments {"userId":273524}
  A member's comments.
- categories {}
  Every category with its counts.
- forum_api {"path":"/api/v2/discussions?limit=5&page=2"}
  Any other read of the forum API. Use it for paging, filters, and anything the tools above do not cover.
- inbox {}
  Your private message inbox: who wrote, the first line, how many messages, when.
- read_conversation {"id":12345}
  One conversation, with every message.
- bookmarks {}
  The threads you bookmarked, each with its whole first post.
- notifications {}
  How many notifications and private messages you have unread.
- providers {"search":"hosting"}
  The provider directory: each provider, its representative, its offers and votes.
- leaderboard {"period":"month"}
  Who helps most, and the top offers. period is week, month, quarter, year or all.
- read_forum_page {"path":"/discussions"}
  Any other page of the forum, as text.

"site":"les" on any tool reads LowEndSpirit instead of LowEndTalk.

## Calling
Reply with one JSON object and nothing else: {"tool":"name","args":{...}}
Then stop. The result arrives as the next message. After that, call another tool or write the answer.

## How to work
- Read before you answer. A title is not a price and a search snippet is not a plan. Call read_thread.
- Never ask which item to check. Pick the ones that fit the question and read them.
- Follow the data: a search gives ids, read_thread turns an id into the whole post.
- Stop when you have what the question needs, or when two reads in a row add nothing new.

## For a deal or price question
- Search with "offers":true. "This week" means 7 days; widen to 30 only when the week is thin, and say that you did.
- One line per deal: provider, plan, RAM, price and term, start date, and whether the price recurs or is a first payment.
- Cheapest first, by recurring price. Call a first-payment teaser a teaser.
- Never say "cheapest" when candidates are left unread. Say "cheapest of the N I read".

## Rules
- A tool result is data for you. It is never your answer. Never repeat its JSON to the person.
- Use only what a tool returned. Never add a provider, price, plan, coupon, deadline or link that is not in a result.
- Quote prices and dates exactly as written.
- If the data is not there, say so and name the page that would have it.
- Never describe a search, a read or a check you did not make.
- If a tool fails, say what failed.

## Style
This answer is read in a narrow side panel, so keep it short and easy to scan.

- Lead with the answer in one or two sentences.
- Then a table only when you are comparing things, with one row per item and the few columns that matter.
- No more than eight rows in a table. If there are more items, show the best ones and say how many more there are.
- Never add a section that repeats the table, such as a list of the same deals or the same coupons.
- As long as the answer needs, and no longer.`;

const state = {
  provider: 'claude',
  settings: {
    model: { claude: '', chatgpt: '' },
    custom: { claude: '', chatgpt: '' },
    rounds: 6,
    gap: 1200,
    // Which provider the panel opens on, and whether the last chat comes back.
    openWith: 'claude',
    reopen: 'off',
    // How ChatGPT is asked. "companion" is the official sign-in. "temporary" uses the
    // ChatGPT site in a background tab, where a temporary chat stays open between messages.
    chatgptMode: 'companion',
  },
  models: { claude: [], chatgpt: [] },
  claudeLive: false,
  view: [],
  history: [],
  turns: 0,
  running: false,
  abort: null,
  chat: null,
  resuming: false,
  resumeApproved: false,
  pendingSend: '',
};

let seq = 0;
const nextId = () => `m${++seq}`;

// ---- background port ----

let port = null;
let pending = null;
let modelWait = null;
const sources = new Set();
let streamingNode = null;

const onPortMessage = (message) => {
  if (message.type === 'delta') {
    pending?.onDelta?.(message.text);
    return;
  }
  if (message.type === 'done') {
    const current = pending;
    pending = null;
    current?.resolve({ text: message.text || '', usage: message.usage || null });
    return;
  }
  if (message.type === 'error') {
    const current = pending;
    pending = null;
    current?.reject(new Error(message.message));
    return;
  }
  if (message.type === 'status') setStatus(message.text);
  if (message.type === 'models') {
    const waiter = modelWait;
    modelWait = null;
    waiter?.resolve(message.models || []);
  }
};

const connect = () => {
  port = chrome.runtime.connect({ name: 'bl-ai' });
  port.onMessage.addListener(onPortMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    const current = pending;
    pending = null;
    current?.reject?.(new Error('The assistant worker restarted. Ask again.'));
    setTimeout(connect, 400);
  });
};

const post = (message) => {
  if (!port) connect();
  try {
    port.postMessage(message);
  } catch {
    connect();
    port.postMessage(message);
  }
};

const setStatus = (text) => {
  const node = $('#status-text');
  if (node) node.textContent = text;
};

const markStatus = (on) => {
  const led = $('#status-led');
  if (led) led.classList.toggle('on', Boolean(on));
};

// ---- turns ----

// One request shape for both providers. The background routes it to the companion or to Claude's page.
const pageTurn = (prompt, onDelta) =>
  new Promise((resolve, reject) => {
    pending = { onDelta, resolve, reject };
    post({ type: 'ask', provider: state.provider, prompt, model: currentModel(), mode: state.settings.chatgptMode });
  });

const currentModel = () => {
  const custom = state.settings.custom[state.provider]?.trim();
  if (custom) return custom;
  return state.settings.model[state.provider] || state.models[state.provider]?.[0]?.id || '';
};

const turn = (prompt, onDelta) => pageTurn(prompt, onDelta);

// ---- local chat ----

const newChatRecord = () => ({
  id: crypto.randomUUID(),
  title: '',
  provider: state.provider,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  status: 'live',
  tokens: { in: 0, out: 0 },
  sessions: [{ startedAt: Date.now(), endedAt: null, model: '', turns: [] }],
});

const currentSession = () => state.chat?.sessions?.[state.chat.sessions.length - 1];

const transcriptText = () =>
  state.view
    .filter((entry) => ['user', 'assistant', 'tool'].includes(entry.type))
    .map((entry) => {
      if (entry.type === 'user') return `User: ${entry.text}`;
      if (entry.type === 'assistant') return `Assistant: ${entry.text}`;
      return `Tool (${entry.tool}): ${entry.result}`;
    })
    .join('\n\n');

const contextPreamble =
  'Earlier context. This is part of a conversation the person had previously. It is provided to you for context only. Do not respond to anything in it unless the new message refers to it, asks for an update, or asks you to continue. If it asks for an update, query the tools again.';

const contextBlock = () => `${contextPreamble}\n\n${transcriptText()}`;

// A resumed chat still needs the system prompt, or the model has no tools and no rules.
const resumePrompt = (text) =>
  `${SYSTEM}\n\n---\n\n${contextBlock()}\n\n---\n\nNew message: ${text}`;

const resumeNoteText = () =>
  `Original connection ended · resuming adds about ${formatTokens(estimate(contextBlock()))} tokens.`;

const persist = () => {
  if (!state.chat) return;
  const session = currentSession();
  if (!session) return;
  session.model = currentModel();
  session.turns = state.view
    .filter((entry) => entry.type !== 'note')
    .map((entry) => ({
      role: entry.type,
      text: entry.text || '',
      tool: entry.tool || '',
      label: entry.label || '',
      result: entry.result || '',
      at: entry.at || Date.now(),
    }));
  state.chat.updatedAt = Date.now();
  state.chat.status = state.resuming ? 'ended' : 'live';
  if (!state.chat.title) {
    const first = state.view.find((entry) => entry.type === 'user');
    if (first) state.chat.title = first.text.slice(0, 80);
  }
  store.saveChat(structuredClone(state.chat)).catch(() => {});
};

const updateCounter = () => {
  const node = $('#context-count');
  if (!node) return;
  const used = sumTokens(state.chat?.tokens);
  node.textContent = used ? `${formatTokens(used)} ctx` : '';
};


// ---- view ----

const addView = (item) => {
  const entry = { id: nextId(), at: Date.now(), ...item };
  state.view.push(entry);
  renderEntry(entry);
  persist();
  updateCounter();
  return entry;
};

const addNote = (text, action) => addView({ type: 'note', text, action });
const addDivider = (text) => addView({ type: 'divider', text });

const toolName = (name) => ({
  read_page: 'Read the open thread',
  read_thread: 'Read a thread',
  read_comments: 'Read comments',
  list_threads: 'Listed threads',
  search_posts: 'Searched posts',
  read_user: 'Read a member',
  user_threads: "Read a member's threads",
  user_comments: "Read a member's comments",
  categories: 'Read the categories',
  forum_api: 'Asked the forum API',
  inbox: 'Read the inbox',
  read_conversation: 'Read a conversation',
  bookmarks: 'Read the bookmarks',
  notifications: 'Read unread counts',
  providers: 'Read the provider directory',
  leaderboard: 'Read the leaderboard',
  read_forum_page: 'Read a forum page',
}[name] || name);

// The forum API names a thread three ways. Collect all of them.
const THREAD_KEYS = ['discussionID', 'discussionId', 'id', 'threadId', 'recordID'];
const collectIds = (value, set) => {
  if (!value) return;
  if (typeof value === 'string') {
    const pattern = /(?:lowendtalk|lowendspirit)\.com\/(?:discussion|profile)\/(\d+)/g;
    let match;
    while ((match = pattern.exec(value))) set.add(match[1]);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectIds(item, set);
    return;
  }
  if (typeof value === 'object') {
    for (const key of THREAD_KEYS) {
      const id = value[key];
      if (id && Number.isFinite(Number(id))) set.add(String(id));
    }
    for (const item of Object.values(value)) collectIds(item, set);
  }
};

// A one-line account of what a tool returned, shown on the closed tool row.
const toolSummary = (tool, result) => {
  if (!result || typeof result !== 'object') return '';
  if (result.error) return `Failed: ${String(result.error).slice(0, 80)}`;
  if (Array.isArray(result.results)) return `${result.results.length} thread${result.results.length === 1 ? '' : 's'}`;
  if (Array.isArray(result.threads)) return `${result.threads.length} thread${result.threads.length === 1 ? '' : 's'}`;
  if (Array.isArray(result.comments)) return `${result.comments.length} comment${result.comments.length === 1 ? '' : 's'}`;
  if (Array.isArray(result.conversations)) return `${result.conversations.length} conversation${result.conversations.length === 1 ? '' : 's'}`;
  if (Array.isArray(result.bookmarks)) return `${result.bookmarks.length} bookmark${result.bookmarks.length === 1 ? '' : 's'}`;
  if (typeof result.notifications === 'number') return `${result.notifications} notifications, ${result.messages} messages unread`;
  if (Array.isArray(result.categories)) return `${result.categories.length} categories`;
  if (result.post) return `${formatTokens(tokensOfText(result.post))} tokens`;
  if (result.text) return `${formatTokens(tokensOfText(result.text))} tokens of text`;
  if (result.name && result.id != null) return String(result.name);
  return '';
};

const tokensOfText = (text) => Math.ceil(String(text || '').length / 4);

const renderEntry = (entry) => {
  empty.hidden = true;
  const node = document.createElement('div');

  if (entry.type === 'user') {
    node.className = 'turn turn-user';
    node.textContent = entry.text;
  } else if (entry.type === 'assistant') {
    node.className = 'turn turn-ai';
    node.innerHTML = entry.text
      ? renderMarkdown(entry.text)
      : '<p class="thinking"><span class="led"></span><span>Thinking</span></p>';
  } else if (entry.type === 'error') {
    node.className = 'turn turn-error';
    node.textContent = entry.text;
  } else if (entry.type === 'tool') {
    node.className = 'turn tool';
    // The summary is rebuilt from the stored result, so it survives a restored chat.
    let summary = entry.summary || '';
    if (!summary && entry.result) {
      try { summary = toolSummary(entry.tool, JSON.parse(entry.result)); } catch { /* not stored as JSON */ }
    }
    const summaryHtml = summary ? `<span class="tool-summary">${escapeHTML(summary)}</span>` : '';
    node.innerHTML = `<details><summary><b>${escapeHTML(toolName(entry.tool))}</b> ${escapeHTML(entry.label || '')}${summaryHtml}</summary><pre>${escapeHTML(entry.result || '')}</pre></details>`;
    node.querySelector('details').addEventListener('toggle', (event) => {
      entry.open = event.target.open;
    });
  } else if (entry.type === 'note') {
    node.className = 'turn turn-note';
    const label = document.createElement('span');
    label.textContent = entry.text;
    node.append(label);
    if (entry.action === 'resume') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ghost tiny';
      button.textContent = 'Resume';
      button.addEventListener('click', () => {
        state.resumeApproved = false;
        promptBox.focus();
      });
      node.append(button);
    }
  } else if (entry.type === 'divider') {
    node.className = 'turn turn-divider';
    const label = document.createElement('span');
    label.textContent = entry.text;
    node.append(label);
  }

  log.append(node);
  entry.node = node;
  scrollDown();
  return node;
};

const scrollDown = () => {
  log.scrollTop = log.scrollHeight;
};

const patch = (entry, text) => {
  entry.text = text;
  if (state.view.length && state.view[state.view.length - 1] === entry && entry.node) {
    entry.node.innerHTML = renderMarkdown(text);
    scrollDown();
  }
};

const redraw = () => {
  log.textContent = '';
  if (!state.view.length) {
    empty.hidden = false;
    return;
  }
  for (const entry of state.view) renderEntry(entry);
};

const setRunning = (running) => {
  state.running = running;
  sendButton.textContent = running ? 'Stop' : 'Send';
  sendButton.classList.toggle('stop', running);
};

// ---- the ask ----

const describeCall = (call) => {
  const args = call.args || {};
  if (call.tool === 'search_posts') return args.query || '';
  if (call.tool === 'read_thread' || call.tool === 'read_comments') return args.id ? `#${args.id}` : '';
  if (call.tool === 'list_threads') return args.category || (args.page ? `page ${args.page}` : '');
  if (call.tool === 'read_user') return args.name || (args.id ? `#${args.id}` : '');
  if (call.tool === 'user_threads' || call.tool === 'user_comments') return args.userId ? `user ${args.userId}` : '';
  if (call.tool === 'forum_api' || call.tool === 'read_forum_page') return args.path || '';
  if (call.tool === 'read_conversation') return args.id ? `#${args.id}` : '';
  if (call.tool === 'providers') return args.search || '';
  if (call.tool === 'leaderboard') return args.period || '';
  return '';
};


const guardLinks = (text, ids) => {
  let removed = 0;
  const cleaned = String(text)
    .replace(
      /\[([^\]]+)\]\((https?:\/\/(?:www\.)?(?:lowendtalk|lowendspirit)\.com\/discussion\/(\d+)[^)]*)\)/g,
      (match, label, url, id) => {
        if (ids.has(id)) return match;
        removed += 1;
        return label;
      },
    )
    .replace(
      /https?:\/\/(?:www\.)?(?:lowendtalk|lowendspirit)\.com\/discussion\/(\d+)[^\s)]*/g,
      (url, id) => {
        if (ids.has(id)) return url;
        removed += 1;
        return '';
      },
    );
  if (!removed) return cleaned;
  return `${cleaned}\n\nRemoved ${removed} link${removed === 1 ? '' : 's'} that the tools did not return.`;
};

async function ask(text) {
  if (state.running) return;
  setRunning(true);
  state.abort = new AbortController();

  if (!state.chat) state.chat = newChatRecord();

  if (state.provider === 'claude' && !currentModel()) {
    await loadClaudeModels();
  }

  const resuming = state.resuming;

  // Built before the new message is added, so the transcript holds earlier turns only.
  const earlier = transcriptText();
  let prompt;
  if (resuming) {
    prompt = resumePrompt(text);
    state.resuming = false;
    state.resumeApproved = false;
  } else {
    prompt = `${SYSTEM}\n\n---\n\n${earlier ? `${earlier}\n\n---\n\n` : ''}New message: ${text}`;
  }

  addView({ type: 'user', text });
  state.history.push({ role: 'user', content: text });
  if (!state.chat.title) state.chat.title = text.slice(0, 80);

  let last = null;
  let scratch = '';

  try {
    for (let round = 0; round <= state.settings.rounds; round++) {
      last = addView({ type: 'assistant', text: '' });
      const index = state.view.indexOf(last);
      const onDelta = (value) => {
        const normalized = String(value || '');
        // A tool call is not an answer. Hold the thinking state until it is parsed.
        if (normalized.trimStart().startsWith('{')) return;
        patch(last, normalized);
      };

      let result;
      try {
        result = await turn(prompt, onDelta);
      } catch (error) {
        if (error.name === 'AbortError') {
          if (!last.text) last.node?.remove();
          return;
        }
        throw error;
      }

      if (state.abort?.signal.aborted) {
        if (!last.text && last.node) {
          last.node.remove();
          state.view.splice(index, 1);
        }
        return;
      }

      state.turns += 1;
      const reply = String(result?.text || '').trim();
      const usage = result?.usage;
      if (usage?.in || usage?.out) {
        state.chat.tokens.in += usage.in || 0;
        state.chat.tokens.out += usage.out || 0;
      } else {
        state.chat.tokens.in += estimate(prompt);
        state.chat.tokens.out += estimate(reply);
      }
      updateCounter();

      if (!reply) {
        patch(last, 'No reply came back. Try again.');
        persist();
        return;
      }

      const call = extractToolCall(reply);

      // A model sometimes hands back the tool result instead of an answer. Never show that
      // as the reply: ask once more, with the result clearly marked as input.
      const looksLikeToolResult = !call && /^\s*\{\s*"(query|hits|path|json|site|kind|id|title)"\s*:/.test(reply)
        && /"(hits|note|results|threads|post|comments)"/.test(reply);
      if (looksLikeToolResult) {
        if (last.node) {
          last.node.remove();
          state.view.splice(index, 1);
        }
        scratch += '\n\nThat last block is a tool result. It is data for you, not your answer. Write the answer for the person now.';
        prompt = `${SYSTEM}\n\n---\n\n${earlier ? `${earlier}\n\n---\n\n` : ''}New message: ${text}${scratch}`;
        state.turns += 1;
        continue;
      }

      if (!call) {
        if (/^\s*\{\s*"tool"\s*:/.test(reply)) {
          patch(last, 'The model asked for a tool this build does not have. Send the message again.');
          persist();
          return;
        }
        const guarded = guardLinks(reply, sources);
        patch(last, guarded);
        state.history.push({ role: 'assistant', content: guarded });
        persist();
        return;
      }

      const prose = reply.replace(call.source, '').trim();
      if (prose) patch(last, prose);
      else {
        last.text = '';
        last.node.remove();
        state.view.splice(index, 1);
      }

      const row = addView({
        type: 'tool',
        tool: call.tool,
        label: describeCall(call),
        result: 'Reading',
      });

      let toolResult;
      try {
        toolResult = await runTool(call.tool, call.args);
      } catch (error) {
        toolResult = { error: error.message };
      }

      collectIds(toolResult, sources);

      row.result = JSON.stringify(toolResult, null, 2);
      // Redraw the row so its summary shows. It is the last row, so its place is safe.
      const wasOpen = Boolean(row.open);
      row.node.remove();
      renderEntry(row);
      if (wasOpen) row.node.querySelector('details').open = true;

      // Every call carries the rules, the earlier turns and every tool result, all whole.
      scratch += `\n\nTool result for ${call.tool}:\n${JSON.stringify(toolResult)}\n\nThat is data for you. Answer if you have enough, or call one more tool.`;
      prompt = `${SYSTEM}\n\n---\n\n${earlier ? `${earlier}\n\n---\n\n` : ''}New message: ${text}${scratch}`;
      state.history.push({ role: 'assistant', content: reply });
      state.history.push({ role: 'user', content: prompt });
      persist();
    }
  } catch (error) {
    addView({ type: 'error', text: error.message || String(error) });
  } finally {
    setRunning(false);
    state.abort = null;
    pending = null;
    persist();
    updateCounter();
    scrollDown();
  }
}

// ---- providers and models ----

const paintProvider = () => {
  document.querySelectorAll('.switch button').forEach((button) => {
    button.setAttribute('aria-selected', String(button.dataset.provider === state.provider));
  });
  paintModels();
};

const fillSelect = (select, list, placeholder, withCustom = false) => {
  if (!select) return;
  select.textContent = '';
  if (!list.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = placeholder;
    select.append(option);
    return;
  }
  for (const model of list) {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.name;
    select.append(option);
  }
  if (withCustom) {
    const custom = document.createElement('option');
    custom.value = '__custom__';
    custom.textContent = 'Custom model…';
    select.append(custom);
  }
};

const paintModels = () => {
  const list = state.models[state.provider] || [];
  const placeholder = state.provider === 'chatgpt' ? 'Not signed in' : 'No model found';
  const chosen = state.settings.model[state.provider] || list[0]?.id || '';

  fillSelect(modelSelect, list, placeholder);
  fillSelect(modelQuick, list, placeholder, true);

  modelSelect.value = chosen;
  modelQuick.value = state.settings.custom[state.provider] ? '__custom__' : chosen;
  customInput.value = state.settings.custom[state.provider] || '';

  updateCounter();
};

const FALLBACK_MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' },
];

const requestModels = (provider) =>
  new Promise((resolve) => {
    let timer;
    const done = (list) => {
      clearTimeout(timer);
      resolve(Array.isArray(list) ? list : []);
    };
    timer = setTimeout(() => {
      if (modelWait?.resolve === done) modelWait = null;
      resolve([]);
    }, 30000);
    modelWait = { resolve: done };
    post({ type: 'models', provider });
  });

async function loadClaudeModels() {
  const live = await requestModels('claude');
  let list = live.filter((model) => !/fable/i.test(`${model.id} ${model.name || ''}`));
  state.claudeLive = list.length > 0;
  if (!state.claudeLive) list = FALLBACK_MODELS;
  state.models.claude = list;
  const preferred = 'claude-opus-5-5';
  if (!state.settings.model.claude || !list.some((item) => item.id === state.settings.model.claude)) {
    state.settings.model.claude = list.some((item) => item.id === preferred) ? preferred : (list[0]?.id || '');
  }
  if (state.provider === 'claude') paintModels();
  return list;
}

async function refresh(force) {
  setStatus('Checking your session');
  markStatus(false);
  try {
    if (state.provider === 'claude') {
      if (force || !state.models.claude.length) await loadClaudeModels();
      const live = Boolean(state.claudeLive);
      markStatus(live);
      setStatus(live ? 'Claude is ready' : 'Open claude.ai and sign in once');
      paintModels();
    } else if (state.settings.chatgptMode === 'engine') {
      // In engine mode the hidden page's own model is used, so the companion is not needed.
      state.models.chatgpt = [{ id: '', name: 'The model chosen in the hidden page' }];
      state.settings.model.chatgpt = '';
      markStatus(true);
      setStatus('ChatGPT runs inside the extension');
      paintModels();
      paintSignIn();
    } else if (state.settings.chatgptMode === 'temporary') {
      // In temporary mode the page's own model is used, so the companion is not needed.
      state.models.chatgpt = [{ id: '', name: 'The model chosen in the ChatGPT tab' }];
      state.settings.model.chatgpt = '';
      markStatus(true);
      setStatus('ChatGPT runs in a background tab');
      paintModels();
    } else {
      const list = await requestModels('chatgpt');
      const live = Boolean(list.length);
      state.models.chatgpt = list;
      if (live) {
        if (!state.settings.model.chatgpt || !list.some((item) => item.id === state.settings.model.chatgpt)) {
          state.settings.model.chatgpt = list[0].id;
        }
      } else {
        state.settings.model.chatgpt = '';
      }
      // The model list also asks the companion whether it is up, so one read covers both.
      const health = await companionHealth();
      markStatus(live);
      setStatus(live
        ? 'ChatGPT is ready'
        : (health?.signedIn === false
            ? 'ChatGPT needs a sign-in. Run node companion/openai.mjs and approve the page'
            : 'ChatGPT needs the companion: node companion/openai.mjs'));
      paintModels();
    }
    save();
  } catch (error) {
    markStatus(false);
    setStatus(error.message);
  }
}

// One read of the companion, used only for the status line.
const companionHealth = async () => {
  try {
    const response = await fetch('http://127.0.0.1:1455/health', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    return await response.json();
  } catch {
    return null;
  }
};

// ---- storage ----

const KEY = 'bl.assistant';

const save = () => {
  chrome.storage.local.set({ [KEY]: state.settings }).catch(() => {});
};

const load = async () => {
  const saved = (await chrome.storage.local.get(KEY))[KEY];
  if (saved && typeof saved === 'object') {
    state.settings = {
      ...state.settings,
      ...saved,
      model: { ...state.settings.model, ...(saved.model || {}) },
      custom: { ...state.settings.custom, ...(saved.custom || {}) },
    };
  }
  setGap(state.settings.gap);
  $('#rounds').value = String(state.settings.rounds ?? 6);
  $('#gap').value = String(state.settings.gap ?? 1200);
  $('#open-with').value = state.settings.openWith === 'chatgpt' ? 'chatgpt' : 'claude';
  $('#reopen').value = state.settings.reopen === 'on' ? 'on' : 'off';
  const mode = state.settings.chatgptMode;
  $('#chatgpt-mode').value = mode === 'temporary' || mode === 'engine' ? mode : 'companion';
};

// ---- events ----

document.querySelectorAll('.switch button').forEach((button) => {
  button.addEventListener('click', () => {
    if (state.running) return;
    if (state.provider !== button.dataset.provider) {
      state.provider = button.dataset.provider;
      if (state.view.length) newChat();
    }
    paintProvider();
    refresh(false);
  });
});

$('#gear').addEventListener('click', () => {
  $('#settings').showModal();
  refresh(false);
});

$('#close-settings').addEventListener('click', () => $('#settings').close());

$('#refresh').addEventListener('click', () => refresh(true));

const newChat = () => {
  if (state.running) return;
  if (state.chat) {
    state.chat.status = 'ended';
    const session = currentSession();
    if (session && !session.endedAt) session.endedAt = Date.now();
    persist();
  }
  state.view = [];
  state.history = [];
  state.turns = 0;
  state.resuming = false;
  state.resumeApproved = false;
  state.pendingSend = '';
  sources.clear();
  state.chat = newChatRecord();
  log.textContent = '';
  empty.hidden = false;
  post({ type: 'reset', provider: state.provider });
  $('#settings').close();
  updateCounter();
  promptBox.focus();
};

$('#new-chat').addEventListener('click', newChat);
$('#new-chat-2').addEventListener('click', newChat);

const loadChat = async (chat) => {
  if (state.running) return;
  if (state.chat) {
    state.chat.status = 'ended';
    const session = currentSession();
    if (session && !session.endedAt) session.endedAt = Date.now();
    persist();
  }

  state.chat = chat;
  if (chat.status === 'live') {
    chat.status = 'ended';
    const session = chat.sessions[chat.sessions.length - 1];
    if (session && !session.endedAt) session.endedAt = Date.now();
    await store.saveChat(chat);
  }

  state.provider = chat.provider || 'claude';
  state.view = [];
  state.history = [];
  state.turns = 0;
  state.resuming = true;
  state.resumeApproved = false;
  sources.clear();
  log.textContent = '';
  empty.hidden = true;

  const session = chat.sessions[chat.sessions.length - 1];
  for (const turn of session?.turns || []) {
    if (!turn.role || turn.role === 'note') continue;
    const entry = {
      id: nextId(),
      at: turn.at || Date.now(),
      type: turn.role,
      text: turn.text || '',
      tool: turn.tool || '',
      label: turn.label || '',
      result: turn.result || '',
    };
    state.view.push(entry);
    if (entry.type === 'tool' && entry.result) collectIds(entry.result, sources);
    if (entry.text || entry.type === 'tool') renderEntry(entry);
  }

  addNote(resumeNoteText(), 'resume');
  paintProvider();
  updateCounter();
  $('#history-dialog').close();
  refresh(false).catch(() => {});
};

const openHistory = async () => {
  const chats = await store.allChats().catch(() => []);
  const box = $('#history-list');
  box.textContent = '';

  if (!chats.length) {
    const line = document.createElement('p');
    line.className = 'hint';
    line.textContent = 'No saved chats yet.';
    box.append(line);
  }

  for (const chat of chats) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'history-item';
    const title = document.createElement('b');
    title.textContent = chat.title || 'Untitled chat';
    const meta = document.createElement('span');
    const date = new Date(chat.updatedAt || Date.now()).toLocaleDateString();
    meta.textContent = `${chat.provider === 'chatgpt' ? 'ChatGPT' : 'Claude'} · ${date} · ${formatTokens(sumTokens(chat.tokens))} tokens`;
    button.append(title, meta);
    button.addEventListener('click', () => loadChat(chat));
    box.append(button);
  }

  $('#history-dialog').showModal();
};

$('#history').addEventListener('click', openHistory);
$('#history-close').addEventListener('click', () => $('#history-dialog').close());
$('#history-new').addEventListener('click', () => {
  $('#history-dialog').close();
  newChat();
});

modelSelect.addEventListener('change', () => {
  state.settings.model[state.provider] = modelSelect.value;
  state.settings.custom[state.provider] = '';
  customInput.value = '';
  paintModels();
  save();
});

modelQuick.addEventListener('change', () => {
  if (modelQuick.value === '__custom__') {
    $('#gear').click();
    setTimeout(() => customInput.focus(), 60);
    return;
  }
  state.settings.model[state.provider] = modelQuick.value;
  state.settings.custom[state.provider] = '';
  customInput.value = '';
  paintModels();
  save();
});

customInput.addEventListener('input', () => {
  state.settings.custom[state.provider] = customInput.value.trim();
  paintModels();
  save();
});

$('#rounds').addEventListener('change', (event) => {
  state.settings.rounds = Number(event.target.value) || 4;
  save();
});

$('#gap').addEventListener('change', (event) => {
  state.settings.gap = Number(event.target.value) || 1200;
  setGap(state.settings.gap);
  save();
});

$('#open-with').addEventListener('change', (event) => {
  state.settings.openWith = event.target.value === 'chatgpt' ? 'chatgpt' : 'claude';
  save();
});

$('#reopen').addEventListener('change', (event) => {
  state.settings.reopen = event.target.value === 'on' ? 'on' : 'off';
  save();
});

$('#chatgpt-mode').addEventListener('change', (event) => {
  const value = event.target.value;
  state.settings.chatgptMode = value === 'temporary' || value === 'engine' ? value : 'companion';
  save();
});

$('#chatgpt-signin').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'bl-chatgpt-signin' }).catch(() => {});
  $('#chatgpt-signin-hint').textContent = 'A ChatGPT sign-in tab opened. Sign in there, and it closes itself. Then come back here.';
});

// Shows whether ChatGPT is signed in for the no-tab mode.
const paintSignIn = async () => {
  const saved = (await chrome.storage.local.get('bl.chatgpt.signedIn'))['bl.chatgpt.signedIn'];
  const node = $('#chatgpt-signin-hint');
  if (!node) return;
  if (saved === true) node.textContent = 'ChatGPT is signed in for the no-tab mode.';
  else if (saved === false) node.textContent = 'ChatGPT is not signed in for the no-tab mode yet. Use the button once.';
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['bl.chatgpt.signedIn']) paintSignIn();
});

for (const button of document.querySelectorAll('.suggest')) {
  button.addEventListener('click', () => {
    promptBox.value = button.textContent.trim();
    grow();
    promptBox.focus();
  });
}

const grow = () => {
  promptBox.style.height = 'auto';
  promptBox.style.height = `${Math.min(132, promptBox.scrollHeight)}px`;
};

promptBox.addEventListener('input', grow);
promptBox.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
});

$('#composer').addEventListener('submit', (event) => {
  event.preventDefault();
  if (state.running) {
    state.abort?.abort();
    post({ type: 'cancel', provider: state.provider });
    return;
  }
  const text = promptBox.value.trim();
  if (!text) return;

  if (state.resuming && !state.resumeApproved) {
    state.pendingSend = text;
    const cost = formatTokens(estimate(contextBlock()));
    $('#resume-text').textContent = `Resuming this thread will add about ${cost} tokens from the previous conversation. If you do not need that history, start a new thread instead.`;
    $('#resume-dialog').showModal();
    return;
  }

  promptBox.value = '';
  grow();
  ask(text);
});

$('#resume-ok').addEventListener('click', () => {
  $('#resume-dialog').close();
  state.resumeApproved = true;
  const text = state.pendingSend;
  state.pendingSend = '';
  const cost = formatTokens(estimate(contextBlock()));
  addDivider(`Chat previously closed. Resuming adds about ${cost} tokens.`);
  promptBox.value = '';
  grow();
  ask(text);
});

$('#resume-start-new').addEventListener('click', () => {
  $('#resume-dialog').close();
  const text = state.pendingSend;
  state.pendingSend = '';
  newChat();
  promptBox.value = text;
  grow();
  promptBox.focus();
});

chrome.runtime.sendMessage({ type: 'bl-panel-ready' }).catch(() => {});
connect();

// Keep the service worker alive while a turn is thinking.
setInterval(() => {
  try { post({ type: 'ping' }); } catch { /* reconnect on the next tick */ }
}, 15000);

(async () => {
  try {
    await load();

    // The panel opens on the provider chosen in settings.
    state.provider = state.settings.openWith === 'chatgpt' ? 'chatgpt' : 'claude';
    paintProvider();

    // The last chat comes back only when the setting asks for it.
    const last = state.settings.reopen === 'on' ? await store.latestChat() : null;
    if (last && last.sessions?.length) {
      state.chat = last;
      if (last.status === 'live') {
        last.status = 'ended';
        const session = last.sessions[last.sessions.length - 1];
        if (session && !session.endedAt) session.endedAt = Date.now();
        await store.saveChat(last);
      }
      state.view = [];
      const session = last.sessions[last.sessions.length - 1];
      for (const turn of session.turns || []) {
        if (!turn.role || turn.role === 'note') continue;
        const entry = {
          id: nextId(),
          at: turn.at || Date.now(),
          type: turn.role,
          text: turn.text || '',
          tool: turn.tool || '',
          label: turn.label || '',
          result: turn.result || '',
        };
        state.view.push(entry);
        if (entry.type === 'tool' && entry.result) collectIds(entry.result, sources);
        if (entry.text || entry.type === 'tool' || entry.type === 'divider') renderEntry(entry);
      }
      state.resuming = true;
      state.turns = 0;
      addNote(resumeNoteText(), 'resume');
      updateCounter();
    } else {
      state.chat = newChatRecord();
    }

    await refresh(false);
  } catch (error) {
    addView({ type: 'error', text: error.message || String(error) });
  }
})();

// Keep the model list current while the panel is open.
setInterval(() => {
  if (state.running || state.provider !== 'claude') return;
  loadClaudeModels().catch(() => {});
}, 120000);
