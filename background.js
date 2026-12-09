// Checks for new releases, opens the update page, and runs the assistant's provider tabs.
// It holds no site data and sends none.
const API = 'https://betterlet-updates.emd437509.workers.dev/latest';
const ALARM = 'bl-check';

const ORIGINS = {
  chatgpt: 'https://chatgpt.com',
  claude: 'https://claude.ai',
};

// The local companion holds the ChatGPT tokens, so none are stored in the extension.
// No answer means it is not running and the hidden tab is used instead.
const COMPANION = 'http://127.0.0.1:1455';

const companion = async (path, body) => {
  try {
    const response = await fetch(`${COMPANION}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(body ? 300000 : 20000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { error: data.error || `The companion returned ${response.status}.` };
    return data;
  } catch {
    return null;
  }
};

const newer = (a, b) => {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
};

const paintBadge = (latest) => {
  const waiting = latest && newer(latest.version, chrome.runtime.getManifest().version);
  chrome.action.setBadgeBackgroundColor({ color: '#1c6b3f' });
  chrome.action.setBadgeText({ text: waiting ? '1' : '' });
};

const check = async () => {
  try {
    const res = await fetch(API, { cache: 'no-store' });
    if (!res.ok) return;
    const latest = await res.json();
    await chrome.storage.local.set({ latest, checkedAt: Date.now() });
    paintBadge(latest);
  } catch {
    // Offline or the service is down. The next alarm tries again.
  }
};

const openUpdate = (query = '') => chrome.tabs.create({ url: chrome.runtime.getURL(`update.html${query}`) });

// Set by the update page just before it reloads the extension.
const finishUpdate = async () => {
  const { updating } = await chrome.storage.local.get('updating');
  if (!updating) return;
  await chrome.storage.local.remove('updating');
  openUpdate('?done=1');
};

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  chrome.alarms.create(ALARM, { periodInMinutes: 360, delayInMinutes: 1 });
  check();
  if (reason === 'install') openUpdate('?welcome=1');
  chrome.sidePanel?.setOptions({ path: 'sidepanel.html', enabled: true }).catch(() => {});
  await finishUpdate();
});

chrome.runtime.onStartup.addListener(check);
// A reload does not always fire onInstalled, so this also runs each time the worker wakes.
finishUpdate();
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) check(); });

// ---- assistant ----

/** One provider tab, reused. Hidden, so the panel stays the only thing on screen. */
const findTab = async (origin) => {
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  return tabs.find((tab) => tab.status === 'complete') || tabs[0] || null;
};

const ensureTab = async (provider) => {
  const origin = ORIGINS[provider];
  const existing = await findTab(origin);
  if (existing) return existing.id;
  const tab = await chrome.tabs.create({ url: `${origin}/`, active: false });
  return tab.id;
};

const waitReady = async (tabId, origin, timeout = 45000) => {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.status === 'complete' && String(tab.url || '').startsWith(origin)) return tab;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error('The provider tab did not finish loading.');
};

/** Scripts are injected only when a request needs them. */
const inject = async (tabId, provider) => {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [`page/${provider}.js`],
    });
  } catch (error) {
    throw new Error(`Could not reach the ${provider} page. ${error.message}`);
  }
};

/** id -> the panel port that started the request. */
const requests = new Map();
const modelRequests = new Map();

const sendToTab = async (tabId, message) => {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return null;
  }
};

const listModels = async (port, provider) => {
  if (provider === 'chatgpt') {
    const live = await companion('/models');
    if (live?.models?.length) {
      port.postMessage({ type: 'models', models: live.models });
      return;
    }
  }

  const origin = ORIGINS[provider];
  if (!origin) throw new Error('Unknown provider.');
  const tabId = await ensureTab(provider);
  await waitReady(tabId, origin);
  await inject(tabId, provider);

  const id = crypto.randomUUID();
  modelRequests.set(id, port);
  const sent = await sendToTab(tabId, { type: 'bl-models', id });
  if (!sent) {
    modelRequests.delete(id);
    throw new Error('The provider page did not answer. Reload the tab and try again.');
  }
};

const askProvider = async (port, { provider, prompt, fresh, model }) => {
  const id = crypto.randomUUID();

  if (provider === 'chatgpt') {
    port.postMessage({ type: 'status', text: 'Asking ChatGPT' });
    const live = await companion('/ask', { prompt, model });
    if (live) {
      if (live.text) port.postMessage({ type: 'done', text: live.text, usage: live.usage });
      else port.postMessage({ type: 'error', message: live.error || 'ChatGPT sent nothing back.' });
      // Nothing to cancel on this path, so release the slot now.
      return null;
    }
  }

  const origin = ORIGINS[provider];
  if (!origin) throw new Error('Unknown provider.');
  const tabId = await ensureTab(provider);

  if (fresh && provider === 'chatgpt') {
    await chrome.tabs.update(tabId, { url: `${origin}/` });
    await new Promise((resolve) => setTimeout(resolve, 900));
  }

  await waitReady(tabId, origin);
  await inject(tabId, provider);
  if (fresh && provider === 'claude') await sendToTab(tabId, { type: 'bl-reset' });

  requests.set(id, port);
  port.postMessage({ type: 'status', text: provider === 'chatgpt' ? 'Sending to ChatGPT' : 'Sending to Claude' });

  const sent = await sendToTab(tabId, { type: 'bl-ask', id, prompt, model });
  if (!sent) {
    requests.delete(id);
    throw new Error('The provider page did not answer. Reload the tab and try again.');
  }
  return id;
};

/** Any forum read goes through a real forum page: same origin, same session, no challenge. */
const FORUM_ORIGINS = ['https://lowendtalk.com', 'https://lowendspirit.com'];

const forumTab = async (origin) => {
  // The active tab first, then any tab on the forum in the window the sidebar is in,
  // then any tab anywhere. Never a new tab.
  const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  const activeHit = active.find((tab) => String(tab.url || '').startsWith(origin) && tab.status === 'complete');
  if (activeHit?.id) return activeHit.id;

  const local = await chrome.tabs.query({ url: `${origin}/*`, lastFocusedWindow: true }).catch(() => []);
  const localHit = local.find((tab) => tab.status === 'complete');
  if (localHit?.id) return localHit.id;

  const anywhere = await chrome.tabs.query({ url: `${origin}/*` }).catch(() => []);
  const anywhereHit = anywhere.find((tab) => tab.status === 'complete') || anywhere[0];
  if (anywhereHit?.id) return anywhereHit.id;

  throw new Error(`Open ${new URL(origin).host} in this window once, then ask again.`);
};

const forumFetch = async (url) => {
  const origin = new URL(url).origin;
  if (!FORUM_ORIGINS.includes(origin)) throw new Error('That is not a forum address.');
  const tabId = await forumTab(origin);
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [url],
    func: async (target) => {
      try {
        const response = await fetch(target, {
          credentials: 'include',
          cache: 'no-store',
          headers: { accept: 'text/html,application/xhtml+xml' },
        });
        return { ok: response.ok, status: response.status, html: await response.text() };
      } catch (error) {
        return { ok: false, status: 0, error: String(error) };
      }
    },
  });
  return result?.result || { ok: false, status: 0, error: 'The forum tab did not answer.' };
};

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'bl-ai') return;
  let current = null;
  port.__clearCurrent = () => { current = null; };

  port.onMessage.addListener((message) => {
    if (message?.type === 'ask') {
      if (current) {
        port.postMessage({ type: 'error', message: 'One question at a time.' });
        return;
      }
      current = 'pending';
      askProvider(port, message)
        .then((id) => { current = id; })
        .catch((error) => {
          current = null;
          port.postMessage({ type: 'error', message: error.message });
        });
      return;
    }
    if (message?.type === 'cancel' && current) {
      const id = current;
      current = null;
      requests.delete(id);
      if (id !== 'pending') {
        findTab(ORIGINS[message.provider || 'chatgpt'])
          .then((tab) => tab && sendToTab(tab.id, { type: 'bl-cancel', id }))
          .catch(() => {});
      }
      port.postMessage({ type: 'done', text: '', cancelled: true });
      return;
    }
    if (message?.type === 'reset') {
      const origin = ORIGINS[message.provider];
      if (!origin) return;
      findTab(origin)
        .then((tab) => {
          if (!tab) return;
          if (message.provider === 'chatgpt') chrome.tabs.update(tab.id, { url: `${origin}/` });
          else sendToTab(tab.id, { type: 'bl-reset' });
        })
        .catch(() => {});
      return;
    }
    if (message?.type === 'models') {
      listModels(port, message.provider)
        .catch((error) => port.postMessage({ type: 'models', models: [], error: error.message }));
    }
  });

  port.onDisconnect.addListener(() => {
    if (current) requests.delete(current);
  });
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'bl-open-update') openUpdate();
  if (message?.type === 'bl-check') {
    check().then(() => respond(true));
    return true;
  }

  if (message?.type === 'bl-open-assistant') {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      chrome.sidePanel.open(tab ? { tabId: tab.id } : {}).catch(() => {});
    });
    return false;
  }

  if (message?.type === 'bl-panel-ready') {
    chrome.sidePanel.setOptions({ path: 'sidepanel.html', enabled: true }).catch(() => {});
    return false;
  }

  if (message?.type === 'bl-models') {
    const port = modelRequests.get(message.id);
    if (port) {
      port.postMessage({ type: 'models', models: message.models || [], error: message.error });
      modelRequests.delete(message.id);
    }
    return false;
  }

  if (message?.type === 'bl-forum-fetch') {
    forumFetch(message.url)
      .then((result) => respond(result))
      .catch((error) => respond({ ok: false, status: 0, error: error.message }));
    return true;
  }

  // Streaming messages from a provider tab.
  if (message?.type?.startsWith('bl-delta') || message?.type === 'bl-done' || message?.type === 'bl-error') {
    const port = requests.get(message.id);
    if (!port) return false;
    try {
      if (message.type === 'bl-delta') port.postMessage({ type: 'delta', text: message.text });
      if (message.type === 'bl-done') {
        port.postMessage({ type: 'done', text: message.text, usage: message.usage, conversationId: message.conversationId });
        requests.delete(message.id);
        port.__clearCurrent?.();
      }
      if (message.type === 'bl-error') {
        port.postMessage({ type: 'error', message: message.message });
        requests.delete(message.id);
        port.__clearCurrent?.();
      }
    } catch {
      requests.delete(message.id);
    }
    return false;
  }

  return false;
});

chrome.commands?.onCommand.addListener(async (name) => {
  if (name !== 'open-assistant') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    await chrome.sidePanel.open(tab ? { tabId: tab.id } : {});
  } catch {
    // The side panel is Chrome only.
  }
});
