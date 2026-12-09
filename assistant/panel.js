// The assistant panel: transcript, the tool loop, and settings.
import { renderMarkdown, escapeHTML, extractToolCall, stripToolCall } from './util.js';
import { runTool, setGap } from './tools.js';
import { hasSession } from './claude.js';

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
const customInput = $('#custom');

const SYSTEM = `I am going to give you a set of read only tools. Here is how to drive them.

To call a tool, reply with one JSON object and nothing else:
{"tool":"tool_name","args":{...}}

Then stop. The result comes back as the next user message. After that, call another tool or write the final answer.

Tool "site" is "let" for LowEndTalk or "les" for LowEndSpirit. Default is "let".

Tools:
- search_threads {"query":"words","site":"let|les"} - matching threads and posts
- list_threads {"category":"offers","page":1,"site":"let|les"} - newest threads, or one category
- read_thread {"id":123,"site":"let|les"} - the thread and its first posts
- read_user {"name":"someone","site":"let|les"} - profile facts
- categories {"site":"let|les"} - the category list

Rules:
- Use only the thread data returned by the tools. Never add a thread, provider, price or link that is not in a tool result.
- Use a tool for anything that depends on live data: offers, prices, a host, a thread, a member, what people said. Never guess prices or availability.
- If the tool results do not show a plan size or price, say you could not confirm it instead of filling the gap.
- Quote prices and dates exactly as written.
- Keep the useful links.
- Short paragraphs. Under 180 words unless asked.
- If a tool fails, say what failed. Never invent threads, users or prices.
- If the question needs no tool, answer briefly.`;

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
    current?.resolve(message.text || '');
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

// ---- view ----

const addView = (item) => {
  const entry = { id: nextId(), ...item };
  state.view.push(entry);
  renderEntry(entry);
  return entry;
};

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
  const body = JSON.stringify(result, null, 0).slice(0, 12000);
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

  addView({ type: 'user', text });
  state.history.push({ role: 'user', content: text });

  if (state.provider === 'claude' && !currentModel()) {
    await loadClaudeModels();
  }

  const fresh = state.turns === 0;
  let prompt = fresh ? `${SYSTEM}\n\n---\n\n${text}` : text;
  let last = null;

  try {
    for (let round = 0; round <= state.settings.rounds; round++) {
      last = addView({ type: 'assistant', text: '' });
      const index = state.view.indexOf(last);
      const onDelta = (value) => {
        const normalized = String(value || '');
        patch(last, normalized);
      };

      let reply;
      try {
        reply = await turn(prompt, onDelta, fresh && round === 0);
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
      reply = String(reply || '').trim();
      if (!reply) {
        patch(last, 'No reply came back. Try again.');
        return;
      }

      const call = extractToolCall(reply);
      if (!call) {
        const guarded = guardLinks(reply, sources);
        beacon('answer', { text: guarded.slice(0, 500) });
        patch(last, guarded);
        state.history.push({ role: 'assistant', content: guarded });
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

      let result;
      try {
        result = await runTool(call.tool, call.args);
      } catch (error) {
        result = { error: error.message };
      }

      collectIds(result, sources);

      row.result = JSON.stringify(result, null, 2).slice(0, 6000);
      row.node.querySelector('pre').textContent = row.result;

      prompt = toolPrompt(call, result);
      state.history.push({ role: 'assistant', content: reply });
      state.history.push({ role: 'user', content: prompt });
    }
  } catch (error) {
    addView({ type: 'error', text: error.message || String(error) });
    debug(`error: ${error.message || error}`);
    beacon('panel-ask-error', { message: error.message || String(error) });
  } finally {
    setRunning(false);
    state.abort = null;
    pending = null;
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

const paintModels = () => {
  const list = state.models[state.provider] || [];
  modelSelect.textContent = '';
  if (!list.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = state.provider === 'chatgpt' ? 'Use the model on the page' : 'No model found';
    modelSelect.append(option);
  }
  for (const model of list) {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.name;
    modelSelect.append(option);
  }
  modelSelect.value = state.settings.model[state.provider] || list[0]?.id || '';
  customInput.value = state.settings.custom[state.provider] || '';

  const model = currentModel();
  $('#model-label').textContent = state.provider === 'chatgpt'
    ? 'ChatGPT uses the model on its page'
    : model
      ? model
      : 'No model yet';
  debug(`${state.provider} | ${list.length} models | ${model || 'none'}`);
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
      const ready = await claude.hasSession();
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
    state.provider = button.dataset.provider;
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
  state.view = [];
  state.history = [];
  state.turns = 0;
  sources.clear();
  log.textContent = '';
  empty.hidden = false;
  post({ type: 'reset', provider: state.provider });
  $('#settings').close();
  promptBox.focus();
};

$('#new-chat').addEventListener('click', newChat);
$('#new-chat-2').addEventListener('click', newChat);

modelSelect.addEventListener('change', () => {
  state.settings.model[state.provider] = modelSelect.value;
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
  promptBox.value = '';
  grow();
  ask(text);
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
