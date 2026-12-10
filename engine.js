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

  /** Waits until the page inside the frame can be scripted and has its message box. */
  const ready = async (timeout = 60000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      try {
        const d = doc();
        if (d && find(COMPOSER)) return d;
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
    await ready();
    const d = doc();
    const box = find(COMPOSER);
    if (!box) throw new Error('ChatGPT has no message box yet. Wait a moment, then try again.');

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

  const reset = async () => {
    // A fresh temporary chat. The address is what puts the page in temporary mode.
    frame.src = 'https://chatgpt.com/?temporary-chat=true';
    await sleep(1500);
    return { ok: true };
  };

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === 'bl-engine-ask') {
      // The request stays open until the reply is complete, so the answer carries the text.
      send(message)
        .then((text) => respond({ ok: true, id: message.id, text }))
        .catch((error) => respond({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === 'bl-engine-reset') {
      reset().then(respond).catch((error) => respond({ ok: false, error: error.message }));
      return true;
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
})();
