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

  // The composer is a rich text editor. Its label changes with the page: "Ask ChatGPT" on a
  // new chat, "Temporary chat" in temporary mode. The editor class is the same in both.
  const composer = () => document.querySelector('.ProseMirror[contenteditable="true"], div[contenteditable="true"][aria-label="Ask ChatGPT"], div[contenteditable="true"]');
  const sendButton = () => document.querySelector('button[aria-label="Send"]');
  const stopButton = () => document.querySelector('button[aria-label*="Stop" i]');

  // The site marks an assistant reply with data-markdown-text-style="assistant-message".
  const turns = () => [...document.querySelectorAll('[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]')];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // The composer is a rich text editor. Setting its text or select-all does not register
  // with the site. A paste event does, so the message arrives the way a pasted message would.
  const pasteInto = (box, text) => {
    box.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(box);
    selection.removeAllRanges();
    selection.addRange(range);

    const data = new DataTransfer();
    data.setData('text/plain', text);
    const event = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    });
    box.dispatchEvent(event);
  };

  // The site takes a moment to register a long message before the send button wakes up.
  const waitReady = async (box, timeout = 30000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (currentAbort?.signal.aborted) return null;
      const button = sendButton();
      if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true' && (box.innerText || '').trim()) return button;
      await sleep(200);
    }
    return null;
  };

  const send = async ({ id, prompt }) => {
    currentAbort = new AbortController();
    try {
      const box = composer();
      if (!box) throw new Error('ChatGPT has no message box yet. Wait for the page to load, then try again.');

      // The page must be in temporary mode before the first message of a chat.
      const tempButton = document.querySelector('button[aria-label*="temporary chat" i]');
      if (!/temporary-chat=true/.test(location.href) && !tempButton) {
        throw new Error('The ChatGPT tab is not in temporary mode. Press New, then try again.');
      }

      const before = turns().length;
      // The site can drop a paste. Check the box, and paste again if the text did not land.
      let button = null;
      for (let attempt = 0; attempt < 3 && !button; attempt++) {
        pasteInto(box, prompt);
        button = await waitReady(box, attempt === 2 ? 30000 : 8000);
        if (!button && (box.innerText || '').trim() !== prompt.trim()) {
          // The text did not land. Clear the box and try once more.
          box.focus();
          document.execCommand('selectAll', false, null);
          document.execCommand('delete', false, null);
          await sleep(300);
        }
      }
      if (!button) throw new Error('ChatGPT did not accept the message. Press New, then send again.');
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
    // A fresh temporary chat. The address is what puts the page in temporary mode, so the
    // page goes there and nowhere else. Navigating on from it starts a normal saved chat.
    if (location.href !== 'https://chatgpt.com/?temporary-chat=true') {
      location.href = 'https://chatgpt.com/?temporary-chat=true';
      return { ok: true, navigated: true };
    }
    const box = composer();
    if (box) pasteInto(box, '');
    return { ok: true, navigated: false };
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
