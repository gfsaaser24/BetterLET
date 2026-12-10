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
  const composer = () => document.querySelector('.ProseMirror[contenteditable="true"], div[contenteditable="true"]');
  const sendButton = () => document.querySelector('button[aria-label="Send"]');
  const stopButton = () => document.querySelector('button[aria-label*="Stop" i]');

  // The site marks an assistant reply with data-markdown-text-style="assistant-message".
  const turns = () => [...document.querySelectorAll('[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]')];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Puts text in the composer the way the editor expects: through its input event.
   *  A synthetic paste event is dropped by the site on a long message. */
  const insertText = (box, text) => {
    box.focus();
    // Select everything, so any text already in the box is replaced.
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(box);
    selection.removeAllRanges();
    selection.addRange(range);

    // A newline in the message must become a new line in the editor.
    const lines = String(text).split('\n');
    document.execCommand('insertText', false, lines[0]);
    for (const line of lines.slice(1)) {
      document.execCommand('insertParagraph');
      if (line) document.execCommand('insertText', false, line);
    }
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

      insertText(box, prompt);
      const button = await waitReady(box);
      if (!button) throw new Error('ChatGPT did not accept the message. Press New, then send again.');

      // Click the button the way a person would: at its own centre, through the mouse
      // events the site listens for.
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y }));
      }

      // The reply streams into the page. The page does not keep every turn, so the number of
      // replies on it can stay the same when a new one arrives. Watch the newest reply's text
      // instead: it has to change from what was there before this message was sent.
      const previous = turns().at(-1)?.innerText?.trim() || '';
      const startedAt = Date.now();
      let last = '';
      let stable = 0;
      let streamedAt = 0;
      for (;;) {
        if (currentAbort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (Date.now() - startedAt > 240000) throw new Error('ChatGPT did not finish in four minutes.');
        await sleep(400);

        if (stopButton()) streamedAt = Date.now();

        const latest = turns().at(-1);
        const text = latest ? (latest.innerText || '').trim() : '';
        if (text && text === last) stable += 1;
        else stable = 0;
        last = text;

        // Done when the reply is new and has settled. If it has the same words as the reply
        // before it, the page streaming and then settling is the sign that it is new.
        const settledAfterStream = streamedAt && !stopButton() && Date.now() - streamedAt > 2000;
        if (text && !stopButton() && stable >= 3 && (text !== previous || settledAfterStream)) break;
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
    if (box) {
      box.focus();
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
    }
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
