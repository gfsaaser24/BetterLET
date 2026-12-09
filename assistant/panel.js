// The assistant panel: transcript, the tool loop, and settings.
import { renderMarkdown, escapeHTML, extractToolCall, stripToolCall } from './util.js';
import { runTool, setGap } from './tools.js';
import { hasSession } from './claude.js';
import * as store from './store.js';
import { estimate, format as formatTokens, sum as sumTokens } from './tokens.js';

const $ = (selector) => document.querySelector(selector);
const log = $('#log');

// Temporary: the tab title is the only thing a debugger outside the extension can read.
const debug = (text) => {
  document.title = `BLA | ${text}`.slice(0, 140);
};

const beacon = (stage, data = {}) => {
  fetch('http://127.0.0.1:7334/log', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'panel', stage, data, at: Date.now() }),
  }).catch(() => {});
};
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
- search_threads {"query":"words","category":"offers","startPage":1,"pages":4,"site":"let"}
  Scans recent listing pages for matching thread titles. Returns scannedPages and nextPage. If nextPage is not null, you may scan it.
- list_threads {"category":"offers","page":1,"site":"let"}
  Returns up to 20 threads and nextPage.
- read_thread {"id":224737,"page":1,"site":"let"}
  Returns up to 8 posts and nextPage. Use page 2 for more.
- read_user {"name":"someone","site":"let"}
- categories {"site":"let"}

Pages are 1 based. Never open a page the previous result did not offer.

## Earlier context
Some messages begin with "Earlier context". That block is a transcript of a previous conversation, provided only so you understand references.

Do not answer it, summarise it, or treat it as a new request. Do not mention it.

Act on it only when the new message refers to it: asks about a result in it, asks for an update, or asks you to continue.

When the new message asks for an update, call the tools again. Treat every number in the transcript as stale.

## Tool results
Results are compact. One line per thread: id, title, price when the title states one, and last activity. Open a thread to read posts.

## Rules
- Use only the thread data returned by the tools. Never add a thread, provider, price or link that is not in a tool result.
- If a result does not show a plan size or price, say you could not confirm it.
- Quote prices and dates exactly as written.
- Link only threads you listed or read.
- Short paragraphs. Under 180 words unless asked.
- If a tool fails, say what failed. Never invent threads, users or prices.
- If the question needs no live data, answer briefly without tools.`;

const state = {
  provider: 'claude',
  settings: {
    model: { claude: '', chatgpt: '' },
    custom: { claude: '', chatgpt: '' },
    rounds: 4,
    gap: 1200,
  },
  models: { claude: [], chatgpt: [] },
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
let deltaSeen = false;
const sources = new Set();
let streamingNode = null;

const onPortMessage = (message) => {
  if (message.type === 'delta') {
    if (!deltaSeen) {
      deltaSeen = true;
      beacon('panel-delta', { len: String(message.text || '').length });
    }
    pending?.onDelta?.(message.text);
    return;
  }
  if (message.type === 'done') {
    beacon('panel-done', { len: String(message.text || '').length });
    const current = pending;
    pending = null;
    current?.resolve({ text: message.text || '', usage: message.usage || null });
    return;
  }
  if (message.type === 'error') {
    beacon('panel-error', { message: message.message });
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
    debug('port disconnected');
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
  debug(text);
};

const markStatus = (on) => {
  const led = $('#status-led');
  if (led) led.classList.toggle('on', Boolean(on));
};

// ---- turns ----

const pageTurn = (provider, prompt, onDelta, fresh) =>
  new Promise((resolve, reject) => {
    pending = { onDelta, resolve, reject };
    deltaSeen = false;
    beacon('panel-ask', { provider, fresh, len: prompt.length });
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

const resumePrompt = (text) =>
  `Earlier context. This is part of a conversation the person had previously. It is provided to you for context only. Do not respond to anything in it unless the new message refers to it, asks for an update, or asks you to continue. If it asks for an update, query the tools again.\n\n${transcriptText()}\n\n---\n\nNew message: ${text}`;

const resumeNoteText = () =>
  `Original connection ended · resuming adds about ${formatTokens(estimate(resumePrompt('')))} tokens.`;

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
  beacon('saved', { tokens: state.chat.tokens, status: state.chat.status, turns: session.turns.length });
};

const updateCounter = () => {
  const node = $('#context-count');
  if (!node) return;
  const used = sumTokens(state.chat?.tokens);
  node.textContent = used ? `${formatTokens(used)} ctx` : '';
  debug(`${formatTokens(used)} ctx | ${state.provider}`);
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
    list_threads: 'Read the thread list',
    read_thread: 'Opened a thread',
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
  if (call.tool === 'list_threads') return args.category ? `in ${args.category}` : '';
  if (call.tool === 'read_thread') return args.id ? `#${args.id}` : '';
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
  addView({ type: 'user', text });
  state.history.push({ role: 'user', content: text });
  if (!state.chat.title) state.chat.title = text.slice(0, 80);

  if (state.provider === 'claude' && !currentModel()) {
    await loadClaudeModels();
  }

  const resuming = state.resuming;
  const fresh = resuming || state.turns === 0;
  let prompt;
  if (resuming) {
    prompt = resumePrompt(text);
    state.resuming = false;
    state.resumeApproved = false;
  } else {
    prompt = fresh ? `${SYSTEM}\n\n---\n\n${text}` : text;
  }
  let last = null;

  try {
    for (let round = 0; round <= state.settings.rounds; round++) {
      last = addView({ type: 'assistant', text: '' });
      const index = state.view.indexOf(last);
      const onDelta = (value) => {
        const normalized = String(value || '');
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
        const guarded = guardLinks(reply, sources);
        beacon('answer', { text: guarded.slice(0, 500) });
        patch(last, guarded);
        state.history.push({ role: 'assistant', content: guarded });
        persist();
        return;
      }

      const prose = stripToolCall(reply);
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

      prompt = toolPrompt(call, toolResult);
      state.history.push({ role: 'assistant', content: reply });
      state.history.push({ role: 'user', content: prompt });
      persist();
    }
  } catch (error) {
    addView({ type: 'error', text: error.message || String(error) });
    debug(`error: ${error.message || error}`);
    beacon('panel-ask-error', { message: error.message || String(error) });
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
  if (withCustom && state.provider !== 'chatgpt') {
    const custom = document.createElement('option');
    custom.value = '__custom__';
    custom.textContent = 'Custom model…';
    select.append(custom);
  }
};

const paintModels = () => {
  const list = state.models[state.provider] || [];
  const placeholder = state.provider === 'chatgpt' ? 'Page model' : 'No model found';
  const chosen = state.settings.model[state.provider] || list[0]?.id || '';

  fillSelect(modelSelect, list, placeholder);
  fillSelect(modelQuick, list, placeholder, true);

  modelSelect.value = chosen;
  modelQuick.value = state.settings.custom[state.provider] ? '__custom__' : chosen;
  customInput.value = state.settings.custom[state.provider] || '';

  debug(`${state.provider} | ${list.length} models | ${currentModel() || 'none'}`);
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
  let list = (await requestModels('claude')).filter((model) => !/fable/i.test(`${model.id} ${model.name || ''}`));
  const fallback = !list.length;
  if (fallback) list = FALLBACK_MODELS;
  beacon('models', { count: list.length, fallback });
  state.models.claude = list;
  const preferred = 'claude-opus-5-5';
  if (!state.settings.model.claude || !list.some((item) => item.id === state.settings.model.claude)) {
    state.settings.model.claude = list.some((item) => item.id === preferred) ? preferred : (list[0]?.id || '');
  }
  if (state.provider === 'claude') paintModels();
  return list;
}

async function refresh(force) {
  setStatus('Checking your sessions');
  markStatus(false);
  try {
    if (state.provider === 'claude') {
      const ready = await hasSession();
      if (!ready) {
        markStatus(false);
        setStatus('Open claude.ai and sign in once');
        state.models.claude = [];
        paintModels();
        return;
      }
      markStatus(true);
      setStatus('Claude is ready');
      if (force || !state.models.claude.length) await loadClaudeModels();
    } else {
      markStatus(true);
      setStatus('ChatGPT runs in a hidden tab');
      state.models.chatgpt = [{ id: '', name: 'Use the model on the page' }];
      state.settings.model.chatgpt = '';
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
  $('#rounds').value = String(state.settings.rounds ?? 4);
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
    const cost = formatTokens(estimate(resumePrompt('')));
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
  const cost = formatTokens(estimate(resumePrompt('')));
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

// Temporary self test: ?selftest=1 runs Claude, ?selftest=chatgpt runs ChatGPT.
// ?ask=... runs any prompt.
const params = new URLSearchParams(location.search);
const selftest = params.get('selftest');
const askParam = params.get('ask');
const ask2Param = params.get('ask2');
const freshParam = params.get('fresh');

const runAsk = async (text) => {
  debug('ask: start');
  const timer = setTimeout(() => debug('ask: timeout'), 180000);
  await ask(text);
  clearTimeout(timer);
  const last = state.view[state.view.length - 1];
  const body = last ? (last.text || last.result || last.tool || '') : '';
  debug(`ask: ${last?.type} | ${String(body).replace(/\s+/g, ' ').slice(0, 90)}`);
};

(async () => {
  try {
    await load();
    paintProvider();

    const last = await store.latestChat();
    if (!freshParam && last && last.sessions?.length) {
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
    debug(`ready | ${state.provider} | ${state.models[state.provider].length} models`);

    if (askParam) {
      await runAsk(askParam);
      if (ask2Param) await runAsk(ask2Param);
    } else if (selftest) {
      if (selftest === 'chatgpt') {
        state.provider = 'chatgpt';
        paintProvider();
      }
      debug(`selftest: ${state.provider} start`);
      const timer = setTimeout(() => debug('selftest: timeout'), 120000);
      await ask('Reply with exactly: ok');
      clearTimeout(timer);
      const last = state.view[state.view.length - 1];
      const text = last ? (last.text || last.result || last.tool || '') : '';
      debug(`selftest: ${last?.type} | ${String(text).replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  } catch (error) {
    debug(`boot error: ${error.message || error}`);
  }
})();

// Poll the model list while the panel is open, and keep the chosen model selected.
setInterval(async () => {
  if (state.running || state.provider !== 'claude') return;
  try {
    if (await hasSession()) {
      beacon('poll', {});
      await loadClaudeModels();
    }
  } catch {
    // The next tick tries again.
  }
}, 120000);
