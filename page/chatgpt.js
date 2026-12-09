// Runs inside chatgpt.com. Each message goes through the site's own composer, so the
// site builds the request and its anti-automation token the normal way.
// No cookie or token is read. Element names come from the live page.
(() => {
  if (globalThis.__blChatGptPage) return;
  globalThis.__blChatGptPage = true;

  const post = (type, id, data = {}) => {
    try { chrome.runtime.sendMessage({ type, id, ...data }); } catch { /* tab closing */ }
  };

  let currentAbort = null;

  const composer = () => document.querySelector('div[contenteditable="true"][aria-label="Ask ChatGPT"], div[contenteditable="true"]');
  const sendButton = () => document.querySelector('button[aria-label="Send"]');
  const stopButton = () => document.querySelector('button[aria-label="Stop"], button[data-testid*="stop-button"]');
  const turns = () => [...document.querySelectorAll('[data-message-author-role="assistant"]')];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const send = async ({ id, prompt }) => {
    currentAbort = new AbortController();
    try {
      const box = composer();
      if (!box) throw new Error('ChatGPT has no message box yet. Wait for the page to load, then try again.');

      const before = turns().length;
      box.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, prompt);

      let button = null;
      for (let i = 0; i < 30 && !button; i++) {
        button = sendButton();
        if (!button || button.disabled) { button = null; await sleep(150); }
      }
      if (!button) throw new Error('The ChatGPT send button did not become ready.');
      button.click();

      // The reply streams into the page. Read the newest assistant turn until it stops changing.
      const startedAt = Date.now();
      let last = '';
      let stable = 0;
      let seenNew = false;
      for (;;) {
        if (currentAbort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (Date.now() - startedAt > 240000) throw new Error('ChatGPT did not finish in four minutes.');
        await sleep(400);

        const all = turns();
        if (all.length > before) seenNew = true;
        const latest = all[all.length - 1];
        const text = seenNew && latest ? (latest.innerText || '').trim() : '';
        if (text && text === last) stable += 1;
        else stable = 0;
        last = text;

        const streaming = Boolean(stopButton());
        if (text && !streaming && stable >= 3) break;
      }

      post('bl-done', id, { text: last });
    } catch (error) {
      if (error.name === 'AbortError') post('bl-done', id, { text: '' });
      else post('bl-error', id, { message: error.message });
    } finally {
      currentAbort = null;
    }
  };

  const reset = async () => {
    // Start a new temporary chat. The button on the page is the site's own way to do it.
    const temporary = document.querySelector('button[aria-label="Temporary chat"], a[aria-label*="Temporary"]');
    if (temporary) temporary.click();
    await sleep(600);
    const box = composer();
    if (box) { box.focus(); document.execCommand('selectAll', false, null); document.execCommand('delete', false, null); }
    return { ok: true };
  };

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === 'bl-ask') {
      send(message);
      respond({ ok: true });
      return true;
    }
    if (message?.type === 'bl-reset') {
      reset().then(respond).catch((error) => respond({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === 'bl-cancel') {
      currentAbort?.abort();
      stopButton()?.click();
      respond({ ok: true });
      return true;
    }
    return false;
  });
})();
