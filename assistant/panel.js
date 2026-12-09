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

const SYSTEM = `You have read only tools for two forums: LowEndTalk ("let") and LowEndSpirit ("les"). Use them for any live data.

## Calling a tool
Reply with one JSON object and nothing else:
{"tool":"tool_name","args":{...}}

Then stop. The result arrives as the next user message. After that, call another tool or write the final answer.

## Tools
- search_posts {"query":"2GB","days":7,"mode":"comments","site":"let"}
  Searches post bodies, not titles. Returns snippets with dates. Use this first when the question names a spec, a price or a plan size.
- search_threads {"query":"words","category":"offers","startPage":1,"pages":4,"site":"let"}
  Scans recent listing pages for matching thread titles. Returns scannedPages and nextPage. If nextPage is not null, you may scan it.
- list_threads {"category":"offers","page":1,"site":"let"}
  Returns up to 20 threads and nextPage.
- read_thread {"id":224737,"page":1,"site":"let"}
  Returns up to 8 posts and nextPage. Use page 2 for more.
- open_threads {"ids":[224737,224384,224481],"site":"let"}
  Opens up to three threads at once and returns each one's title, start date and first post. Use this to compare offers in one round.
- read_user {"name":"someone","site":"let"}
- categories {"site":"let"}

Pages are 1 based. Never open a page the previous result did not offer.

## How to answer a deal question
This is a search task, not a chat. Work until you can name the options. Do not ask which offer to check: the person asked the question because they want the answer.

1. Find candidates with search_posts. Search the spec and the price shape separately: "2GB", "2 GB", "2048MB", "$4". Start with days 7 for "this week"; widen to 30 only when the week is thin, and say that you widened it.
2. Open every plausible candidate with open_threads, three at a time. Read the first post, and read_thread when it does not carry the terms.
3. When the listing is the better source, use list_threads on offers and follow nextPage while the page is full of offers.
4. Stop when two searches in a row return nothing new, or when you have opened every plausible candidate. Then answer.

## What the answer must contain
- One line per deal: provider, plan, RAM, price and term, start date, and whether the price is recurring or a first payment.
- Cheapest first, by recurring price. Name a first-payment teaser as a teaser.
- A closing line saying what you checked and what you did not: "I opened 6 offers from this week" beats "there may be others".
- Never call something "the cheapest" when other candidates were left unopened. Say "the cheapest of the N I opened".

## Never
- Never ask which offer to check.
- Never quote a title as if it were a price.
- Never invent stock, coupons, deadlines or links.
- Never answer a spec question from titles.

## Earlier context
Some messages begin with "Earlier context". That block is a transcript of a previous conversation, provided only so you understand references.

Do not answer it, summarise it, or treat it as a new request. Do not mention it.

Act on it only when the new message refers to it: asks about a result in it, asks for an update, or asks you to continue.

When the new message asks for an update, call the tools again. Treat every number in the transcript as stale.

## Tool results
Results are compact. One line per thread: id, title, replies, start date when the page gives one, and last activity. A title is not an offer. Open the thread to read the plan, the price and the terms.

## Rules
- Use only the thread data returned by the tools. Never add a thread, provider, price or link that is not in a tool result.
- If a result does not show a plan size or price, say you could not confirm it.
- Quote prices and dates exactly as written.
- Link only threads you listed or read.
- As long as the answer needs, and no longer. No padding, no preamble.
- If a tool fails, say what failed. Never invent threads, users or prices.
- If the question needs no live data, answer briefly without tools.`;

const state = {
  provider: 'claude',
  settings: {
    model: { claude: '', chatgpt: '' },
    custom: { claude: '', chatgpt: '' },
    rounds: 6,
    gap: 1200,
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

const pageTurn = (provider, prompt, onDelta, fresh) =>
  new Promise((resolve, reject) => {
    pending = { onDelta, resolve, reject };
    post({ type: 'ask', provider, prompt, fresh, model: currentModel() });
  });

const currentModel = () => {
  const custom = state.settings.custom[state.provider]?.trim();
  if (custom) return custom;
  return state.settings.model[state.provider] || state.models[state.provider]?.[0]?.id || '';
};

const turn = (prompt, onDelta, fresh) => pageTurn(state.provider, prompt, onDelta, fresh);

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

const toolName = (name) =>
  ({
    search_threads: 'Searched the forum',
    search_posts: 'Searched posts',
    list_threads: 'Read the thread list',
    read_thread: 'Opened a thread',
    open_threads: 'Compared threads',
    read_user: 'Read a profile',
    categories: 'Read the categories',
  }[name] || name);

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
    node.innerHTML = `<details><summary><b>${escapeHTML(toolName(entry.tool))}</b> ${escapeHTML(entry.label || '')}</summary><pre>${escapeHTML(entry.result || '')}</pre></details>`;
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
  if (call.tool === 'search_threads') return args.query || '';
  if (call.tool === 'search_posts') return args.query || '';
  if (call.tool === 'list_threads') return args.category ? `in ${args.category}` : '';
  if (call.tool === 'read_thread') return args.id ? `#${args.id}` : '';
  if (call.tool === 'open_threads') {
    const ids = Array.isArray(args.ids) ? args.ids : [args.ids];
    return ids.filter(Boolean).map((id) => `#${id}`).join(' ');
  }
  if (call.tool === 'read_user') return args.name || '';
  return '';
};

const toolPrompt = (call, result) => {
  const body = JSON.stringify(result, null, 0);
  return `Tool result for ${call.tool}:\n${body}\n\nAnswer if you have enough, or call one more tool.`;
};

const collectIds = (value, set) => {
  if (!value) return;
  if (typeof value === 'string') {
    const pattern = /(?:lowendtalk|lowendspirit)\.com\/discussion\/(\d+)/g;
    let match;
    while ((match = pattern.exec(value))) set.add(match[1]);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectIds(item, set);
    return;
  }
  if (typeof value === 'object') {
    if (value.id && value.title) set.add(String(value.id));
    for (const item of Object.values(value)) collectIds(item, set);
  }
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
  const fresh = resuming || state.turns === 0;
  const stateless = state.provider === 'chatgpt';

  // Built before the new message is added, so the transcript holds earlier turns only.
  const earlier = stateless ? transcriptText() : '';
  let prompt;
  if (resuming) {
    prompt = resumePrompt(text);
    state.resuming = false;
    state.resumeApproved = false;
  } else if (stateless) {
    prompt = `${SYSTEM}\n\n---\n\n${earlier ? `${earlier}\n\n---\n\n` : ''}New message: ${text}`;
  } else {
    prompt = fresh ? `${SYSTEM}\n\n---\n\n${text}` : text;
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
        result = await turn(prompt, onDelta, fresh && round === 0);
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
      row.node.querySelector('pre').textContent = row.result;

      if (stateless) {
        // No conversation state, so the question and every tool result go out again.
        scratch += `\n\nTool result for ${call.tool}:\n${JSON.stringify(toolResult)}\n\nAnswer if you have enough, or call one more tool.`;
        prompt = `${SYSTEM}\n\n---\n\n${earlier ? `${earlier}\n\n---\n\n` : ''}New message: ${text}${scratch}`;
      } else {
        prompt = toolPrompt(call, toolResult);
      }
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
    } else {
      const list = await requestModels('chatgpt');
      state.models.chatgpt = list;
      if (list.length) {
        markStatus(true);
        setStatus('ChatGPT is ready');
        if (!state.settings.model.chatgpt || !list.some((item) => item.id === state.settings.model.chatgpt)) {
          state.settings.model.chatgpt = list[0].id;
        }
      } else {
        markStatus(false);
        setStatus('ChatGPT needs the companion: node companion/openai.mjs');
        state.settings.model.chatgpt = '';
      }
      paintModels();
    }
    save();
  } catch (error) {
    markStatus(false);
    setStatus(error.message);
  }
}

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
    paintProvider();

    const last = await store.latestChat();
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
