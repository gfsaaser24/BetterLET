// Checks for new releases, opens the update page, and carries the assistant's traffic.
// It holds no site data and sends none.
const API = 'https://betterlet-updates.emd437509.workers.dev/latest';
const ALARM = 'bl-check';

const CLAUDE_ORIGIN = 'https://claude.ai';

// The local companion holds the ChatGPT tokens, so none are stored in the extension.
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

// One contract for both providers. The panel sends { type: 'ask', provider, prompt, model }
// and gets back delta, then done or error. ChatGPT goes to the local companion, Claude to
// its own page. Tools never see which one answered.

/** The open forum tab, and the API calls it makes on the extension's behalf. */
const FORUM_ORIGINS = ['https://lowendtalk.com', 'https://lowendspirit.com'];

const forumTab = async () => {
  const isForum = (tab) => FORUM_ORIGINS.some((origin) => String(tab.url || '').startsWith(origin));
  const tabs = await chrome.tabs.query({ lastFocusedWindow: true }).catch(() => []);
  return tabs.find((tab) => tab.active && isForum(tab))
    || tabs.find((tab) => tab.status === 'complete' && isForum(tab))
    || null;
};

const openPage = async () => {
  const tab = await forumTab();
  if (!tab?.id) throw new Error('No forum tab in this window. Open lowendtalk.com or lowendspirit.com once, then ask again.');
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => ({ url: location.href, html: document.documentElement.outerHTML }),
  });
  const page = result?.result;
  if (!page?.html) throw new Error('The forum tab did not answer. Reload it, then ask again.');
  return page;
};

const forumApi = async (path) => {
  if (!String(path || '').startsWith('/api/v2/')) throw new Error('Not a forum API path.');
  const tab = await forumTab();
  if (!tab?.id) throw new Error('No forum tab in this window. Open lowendtalk.com or lowendspirit.com once, then ask again.');
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    args: [path],
    func: async (target) => {
      try {
        const response = await fetch(target, {
          credentials: 'include',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        });
        const text = await response.text();
        if (!response.ok) return { status: response.status, error: text.slice(0, 200) };
        try {
          return { status: response.status, data: JSON.parse(text) };
        } catch {
          return { status: response.status, error: 'The forum did not send JSON.' };
        }
      } catch (error) {
        return { status: 0, error: String(error) };
      }
    },
  });
  const payload = result?.result;
  if (!payload) throw new Error('The forum tab did not answer.');
  if (payload.error) throw new Error(payload.error);
  return payload.data;
};

/** Pages the site delivers whole: inbox, bookmarks, directory, leaderboard.
 *  Fetched in the forum tab with its session, and read as text. No navigation. */
const forumPage = async (path) => {
  if (!/^\/[A-Za-z0-9\-._~/?=&%+,]*$/.test(String(path || ''))) throw new Error('Not a forum page path.');
  const tab = await forumTab();
  if (!tab?.id) throw new Error('No forum tab in this window. Open lowendtalk.com or lowendspirit.com once, then again.');
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    args: [path],
    func: async (target) => {
      try {
        const response = await fetch(target, { credentials: 'include', cache: 'no-store', headers: { accept: 'text/html' } });
        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const main = doc.querySelector('.Frame-content, #main, main, body');
        const clone = main.cloneNode(true);
        // Navigation, ads and images are not content.
        clone.querySelectorAll('script, style, nav, header, footer, .Ads, .Ad, iframe, img, noscript').forEach((node) => node.remove());
        // The text is what the page tools show. The HTML is kept for tools that read
        // the page's own structure, such as a member profile.
        return { status: response.status, url: response.url, html, text: (clone.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() };
      } catch (error) {
        return { status: 0, error: String(error) };
      }
    },
  });
  const payload = result?.result;
  if (!payload) throw new Error('The forum tab did not answer.');
  if (payload.error) throw new Error(payload.error);
  if (payload.status >= 400) throw new Error(`The forum returned ${payload.status} for ${path}.`);
  return payload;
};

/** Claude: one hidden page, reused, never focused. An existing Claude tab is used in place,
 *  so the assistant never moves it or opens a second one. */
const claudeTab = async () => {
  const origin = CLAUDE_ORIGIN;
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  const ready = tabs.find((tab) => tab.status === 'complete') || tabs[0];
  if (ready?.id) return ready.id;
  const tab = await chrome.tabs.create({ url: `${origin}/`, active: false });
  return tab.id;
};

const CHATGPT_ORIGIN = 'https://chatgpt.com';

/** True when a tab is already open on that site. Never opens one. */
const hasTab = async (origin) => Boolean(await chrome.tabs.query({ url: `${origin}/*` }).catch(() => []));

/** ChatGPT temporary mode: one background tab, opened once and reused.
 *  An existing ChatGPT tab is used in place, so a second one is never opened. */
const chatgptTab = async () => {
  const tabs = await chrome.tabs.query({ url: `${CHATGPT_ORIGIN}/*` });
  const ready = tabs.find((tab) => tab.status === 'complete') || tabs[0];
  if (ready?.id) return ready.id;
  const tab = await chrome.tabs.create({ url: `${CHATGPT_ORIGIN}/?temporary-chat=true`, active: false });
  return tab.id;
};

const injectChatgpt = async (tabId) => {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['page/chatgpt.js'] });
  } catch (error) {
    throw new Error(`Could not reach the ChatGPT page. ${error.message}`);
  }
};

const sendViaTab = async (port, tabId, message) => {
  const id = crypto.randomUUID();
  requests.set(id, port);
  port.postMessage({ type: 'status', text: message.status || 'Sending' });
  const sent = await sendToTab(tabId, { ...message, id });
  if (!sent) {
    requests.delete(id);
    throw new Error('The page did not answer. Reload it and try again.');
  }
  return id;
};

/** The engine: an invisible extension page that holds ChatGPT in a frame.
 *  No browser tab and no window. Started once and kept while the assistant is in use. */
const ensureEngine = async () => {
  if (await chrome.offscreen.hasDocument?.()) return;
  await chrome.offscreen.createDocument({
    url: 'engine.html',
    reasons: ['IFRAME_SCRIPTING'],
    justification: 'Runs the ChatGPT page inside the assistant without a browser tab.',
  });
};

/** Opens one visible page for signing in to ChatGPT inside the extension.
 *  It shares the hidden page's storage, so the sign-in carries over. */
const openChatGptSignIn = async () => {
  await ensureEngine();
  const existing = await chrome.tabs.query({ url: chrome.runtime.getURL('signin.html') });
  if (existing[0]?.id) {
    await chrome.tabs.update(existing[0].id, { active: true });
    return;
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL('signin.html'), active: true });
};

const sendViaEngine = async (port, message) => {
  // No id is needed here. The engine answers this request directly with the reply text.
  const answer = await new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (result) => {
      if (chrome.runtime.lastError) resolve({ error: 'The assistant engine is not running. Open the panel and try again.' });
      else resolve(result);
    });
  });
  if (!answer?.ok) {
    port.postMessage({ type: 'error', message: answer?.error || 'The assistant engine did not answer.' });
    return null;
  }
  // The engine holds the request open until the reply is complete, so the text is in the answer.
  port.postMessage({ type: 'done', text: answer.text || '' });
  return null;
};

const waitReady = async (tabId, origin, timeout = 45000) => {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.status === 'complete' && String(tab.url || '').startsWith(origin)) return tab;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error('Claude did not finish loading. Open claude.ai once, then try again.');
};

const inject = async (tabId) => {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['page/claude.js'] });
  } catch (error) {
    throw new Error(`Could not reach the Claude page. ${error.message}`);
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
    port.postMessage({ type: 'models', models: live?.models || [], error: live?.error });
    return;
  }

  const tabId = await claudeTab();
  await waitReady(tabId, CLAUDE_ORIGIN);
  await inject(tabId);

  const id = crypto.randomUUID();
  modelRequests.set(id, port);
  const sent = await sendToTab(tabId, { type: 'bl-models', id });
  if (!sent) {
    modelRequests.delete(id);
    port.postMessage({ type: 'models', models: [], error: 'The Claude page did not answer. Reload claude.ai and try again.' });
  }
};

const askProvider = async (port, { provider, prompt, model, mode }) => {
  const id = crypto.randomUUID();

  // ChatGPT engine mode: an invisible page holds ChatGPT in a frame. No tab, no window.
  if (provider === 'chatgpt' && mode === 'engine') {
    port.postMessage({ type: 'status', text: 'Asking ChatGPT' });
    await ensureEngine();
    return sendViaEngine(port, { type: 'bl-engine-ask', prompt });
  }

  // ChatGPT temporary mode: the message goes through the page's own composer, so the
  // site makes the request and the temporary chat stays open between messages.
  if (provider === 'chatgpt' && mode === 'temporary') {
    const tabId = await chatgptTab();
    await waitReady(tabId, CHATGPT_ORIGIN);
    await injectChatgpt(tabId);
    return sendViaTab(port, tabId, { type: 'bl-ask', prompt, status: 'Asking ChatGPT' });
  }

  if (provider === 'chatgpt') {
    port.postMessage({ type: 'status', text: 'Asking ChatGPT' });
    const live = await companion('/ask', { prompt, model });
    if (live?.text) {
      port.postMessage({ type: 'done', text: live.text, usage: live.usage });
      return null;
    }
    port.postMessage({ type: 'error', message: live?.error || 'The ChatGPT companion is not running. Start it with: node companion/openai.mjs' });
    return null;
  }

  const tabId = await claudeTab();
  await waitReady(tabId, CLAUDE_ORIGIN);
  await inject(tabId);

  requests.set(id, port);
  port.postMessage({ type: 'status', text: 'Asking Claude' });

  const sent = await sendToTab(tabId, { type: 'bl-ask', id, prompt, model });
  if (!sent) {
    requests.delete(id);
    throw new Error('The Claude page did not answer. Reload claude.ai and try again.');
  }
  return id;
};

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'bl-ai') return;
  let current = null;
  // Called when a reply or an error is delivered, so the next question is accepted.
  port.__release = () => { current = null; };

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
      if (id !== 'pending' && id !== null) {
        // The cancel goes to whichever page is holding the request. A page with no
        // request for that id ignores it.
        claudeTab()
          .then((tabId) => sendToTab(tabId, { type: 'bl-cancel', id }))
          .catch(() => {});
        hasTab(CHATGPT_ORIGIN).then((open) => {
          if (!open) return undefined;
          return chatgptTab().then((tabId) => sendToTab(tabId, { type: 'bl-cancel', id }));
        }).catch(() => {});
      }
      port.postMessage({ type: 'done', text: '', cancelled: true });
      return;
    }
    if (message?.type === 'reset') {
      // Claude keeps one page, the ChatGPT tab keeps a temporary chat, and the engine holds
      // its own page. All three are told to start over. A page that is not open is not opened.
      claudeTab()
        .then((tabId) => sendToTab(tabId, { type: 'bl-reset' }))
        .catch(() => {});
      hasTab(CHATGPT_ORIGIN).then((open) => {
        if (!open) return undefined;
        return chatgptTab().then((tabId) => sendToTab(tabId, { type: 'bl-reset' }));
      }).catch(() => {});
      chrome.runtime.sendMessage({ type: 'bl-engine-reset' }).catch(() => {});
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

  if (message?.type === 'bl-open-page') {
    openPage()
      .then((result) => respond(result))
      .catch((error) => respond({ error: error.message }));
    return true;
  }

  if (message?.type === 'bl-chatgpt-signin') {
    openChatGptSignIn()
      .then(() => respond({ ok: true }))
      .catch((error) => respond({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === 'bl-signin-state') {
    // The sign-in page reports the state while it is open, and the worker keeps the last one.
    chrome.storage.local.get('bl.chatgpt.signedIn')
      .then((state) => respond({ signedIn: state['bl.chatgpt.signedIn'] === true }))
      .catch(() => respond({ signedIn: false }));
    return true;
  }

  if (message?.type === 'bl-forum-api') {
    forumApi(message.path)
      .then((data) => respond({ data }))
      .catch((error) => respond({ error: error.message }));
    return true;
  }

  if (message?.type === 'bl-forum-page') {
    forumPage(message.path)
      .then((result) => respond(result))
      .catch((error) => respond({ error: error.message }));
    return true;
  }

  if (message?.type === 'bl-engine-log' && message.stage === 'signed-in-state') {
    // The engine says whether ChatGPT is signed in on its hidden page.
    if (message.signedIn !== undefined) {
      chrome.storage.local.set({ 'bl.chatgpt.signedIn': message.signedIn === true }).catch(() => {});
    }
    return false;
  }

  if (message?.type === 'bl-signin-report') {
    // The sign-in page reports the state. On a successful sign-in, the hidden engine page
    // is reloaded so that it picks up the new sign-in.
    const signedIn = message.signedIn === true;
    chrome.storage.local.set({ 'bl.chatgpt.signedIn': signedIn }).catch(() => {});
    if (signedIn) chrome.runtime.sendMessage({ type: 'bl-engine-reload' }).catch(() => {});
    return false;
  }

  // Streaming messages from the Claude page.
  if (message?.type?.startsWith('bl-delta') || message?.type === 'bl-done' || message?.type === 'bl-error') {
    const port = requests.get(message.id);
    if (!port) return false;
    try {
      if (message.type === 'bl-delta') port.postMessage({ type: 'delta', text: message.text });
      if (message.type === 'bl-done') {
        port.postMessage({ type: 'done', text: message.text, usage: message.usage });
        requests.delete(message.id);
        // The reply is delivered, so the panel may send the next round.
        port.__release?.();
      }
      if (message.type === 'bl-error') {
        port.postMessage({ type: 'error', message: message.message });
        requests.delete(message.id);
        port.__release?.();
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
