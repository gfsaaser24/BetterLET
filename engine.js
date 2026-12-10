// Runs in the invisible extension page. It drives the ChatGPT page held in the frame,
// so no browser tab or window is needed. The worker starts the page and talks to it by message.
//
// The message goes through the site's own composer, so the site builds the request and its
// anti-automation token the normal way. No cookie or token is read.
(() => {
  const frame = document.getElementById('page');

  // Names taken from the live page, with a variant for each, since the site changes them.
  const COMPOSER = [
    'form[data-chatgpt-composer] [data-composer-markdown][contenteditable="true"][role="textbox"]',
    '.ProseMirror[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
  ].join(', ');

  // A finished reply is followed by its copy button. That is the sign the reply is complete.
  const DONE = 'button[data-testid="copy-turn-action-button"]';
  const REPLY = '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]';

  const doc = () => frame.contentDocument;
  const find = (selector) => doc()?.querySelector(selector);
  const all = (selector) => [...(doc()?.querySelectorAll(selector) || [])];

  const log = (stage, data = {}) => {
    try { chrome.runtime.sendMessage({ type: 'bl-engine-log', stage, ...data }); } catch { /* worker asleep */ }
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Waits for the page inside the frame to load. Returns whether it has a message box,
   *  which is the sign that ChatGPT is signed in. */
  const ready = async (timeout = 60000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      try {
        const d = doc();
        if (d && d.readyState !== 'loading') {
          // Give the app a moment to draw after the document loads.
          const drawn = Date.now() + 15000;
          while (Date.now() < drawn) {
            if (find(COMPOSER)) return true;
            await sleep(300);
          }
          return false;
        }
      } catch { /* frame still loading, or on another origin */ }
      await sleep(300);
    }
    throw new Error('The ChatGPT page did not load inside the assistant.');
  };

  /** Puts the message in the composer through the editor's own input commands. */
  const insertText = (box, text) => {
    box.focus();
    const selection = doc().getSelection();
    const range = doc().createRange();
    range.selectNodeContents(box);
    selection.removeAllRanges();
    selection.addRange(range);
    const lines = String(text).split('\n');
    doc().execCommand('insertText', false, lines[0]);
    for (const line of lines.slice(1)) {
      doc().execCommand('insertParagraph');
      if (line) doc().execCommand('insertText', false, line);
    }
  };

  const send = async ({ id, prompt }) => {
    const signedIn = await ready();
    const d = doc();
    // No message box means ChatGPT is signed out on the hidden page.
    if (!signedIn) throw new Error('ChatGPT is not signed in for the no-tab mode. Open Settings and press Sign in to ChatGPT.');
    const box = find(COMPOSER);

    const doneBefore = all(DONE).length;
    const previous = all(REPLY).at(-1)?.innerText?.trim() || '';
    insertText(box, prompt);

    // Wait for the send button to wake, which the site does once it has registered the text.
    let button = null;
    const until = Date.now() + 30000;
    while (Date.now() < until && !button) {
      const candidates = all('button[aria-label="Send"], button[data-testid="send-button"]');
      button = candidates.find((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true') || null;
      if (!button) await sleep(200);
    }
    if (!button) throw new Error('ChatGPT did not accept the message. Press New, then send again.');

    const rect = button.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: frame.contentWindow, clientX: x, clientY: y }));
    }

    // The reply is complete when a new copy button has appeared under it.
    const startedAt = Date.now();
    let last = '';
    let stable = 0;
    while (Date.now() - startedAt < 240000) {
      await sleep(400);
      if (all(DONE).length > doneBefore) {
        const text = all(REPLY).at(-1)?.innerText?.trim() || '';
        if (text && text === last) {
          stable += 1;
          if (stable >= 2 && text !== previous) return text;
        } else {
          stable = 0;
        }
        last = text;
      }
    }
    throw new Error('ChatGPT did not finish in four minutes.');
  };

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === 'bl-engine-ask') {
      // The request stays open until the reply is complete, so the answer carries the text.
      send(message)
        .then((text) => respond({ ok: true, id: message.id, text }))
        .catch((error) => respond({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === 'bl-engine-reset' || message?.type === 'bl-engine-reload') {
      // Start a fresh temporary chat. The address is what puts the page in temporary mode.
      // A reload after signing in lets this page pick up the new sign-in.
      frame.src = 'https://chatgpt.com/?temporary-chat=true';
      respond({ ok: true });
      return false;
    }
    if (message?.type === 'bl-engine-status') {
      try {
        respond({ ok: true, loaded: Boolean(doc()), url: frame.contentWindow?.location?.href || '', composer: Boolean(find(COMPOSER)) });
      } catch {
        respond({ ok: true, loaded: Boolean(doc()), url: '', composer: false });
      }
      return false;
    }
    return false;
  });

  log('engine-started');

  // Report whether ChatGPT is signed in on the hidden page, so the panel can show it.
  // Sent when the state changes, and never as a reply, so it cannot loop.
  let lastSignedIn = null;
  setInterval(() => {
    let signedIn = false;
    try { signedIn = Boolean(find(COMPOSER)); } catch { /* frame still loading */ }
    // The first reading is reported too, so the panel shows the state after a reload.
    if (signedIn !== lastSignedIn) {
      lastSignedIn = signedIn;
      log('signed-in-state', { signedIn });
    }
  }, 2000);
})();
