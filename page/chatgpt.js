// Drives the ChatGPT page in a hidden tab. The page keeps its own session, so no
// cookies, tokens or keys ever leave it. Replies are read from the page text.
(() => {
  if (globalThis.__blChatGpt) return;
  globalThis.__blChatGpt = true;

  const JUNK = /^(Copy|Read aloud|Share|More actions|Good response|Bad response|Copy message|Share prompt|Edit message)$/;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const composer = () =>
    document.querySelector('#prompt-textarea') ||
    document.querySelector('form div.ProseMirror[contenteditable="true"]') ||
    document.querySelector('div.ProseMirror[contenteditable="true"]') ||
    document.querySelector('textarea[data-id="root"]');

  const stopButton = () =>
    document.querySelector('[data-testid="stop-button"]') ||
    document.querySelector('button[aria-label*="Stop" i]');

  const clean = (text) =>
    text
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => !JUNK.test(line.trim()))
      .join('\n')
      .replace(/^ChatGPT can make mistakes[\s\S]*$/m, '')
      .trim();

  const readAnswer = () => {
    const nodes = document.querySelectorAll('[data-message-author-role="assistant"]');
    if (nodes.length) return clean(nodes[nodes.length - 1].innerText);
    const main = document.querySelector('main') || document.body;
    const text = main.innerText || '';
    const mark = 'ChatGPT said:';
    const at = text.lastIndexOf(mark);
    if (at === -1) return '';
    return clean(text.slice(at + mark.length));
  };

  const typeInto = (el, text) => {
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    if (!document.execCommand('insertText', false, text)) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    }
  };

  const pressSend = async (el) => {
    for (let i = 0; i < 12; i++) {
      const button = [...document.querySelectorAll('button')].find((node) => {
        const label = `${node.getAttribute('aria-label') || ''} ${node.dataset.testid || ''}`;
        return /send/i.test(label) && !node.disabled;
      });
      if (button) {
        button.click();
        return true;
      }
      await sleep(250);
    }
    el.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
    }));
    return true;
  };

  const waitForComposer = async (timeout) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const el = composer();
      if (el) return el;
      await sleep(300);
    }
    return null;
  };

  const conversationId = () => {
    const match = location.pathname.match(/\/c\/([0-9a-f-]{36})/);
    return match ? match[1] : null;
  };

  let cancelled = false;

  const ask = async (request) => {
    const { id, prompt } = request;
    cancelled = false;
    const post = (type, data = {}) => {
      try { chrome.runtime.sendMessage({ type, id, ...data }); } catch { /* tab closing */ }
    };

    const el = await waitForComposer(25000);
    if (!el) {
      post('bl-error', { message: 'The ChatGPT box did not appear. Open chatgpt.com once and sign in.' });
      return;
    }

    await sleep(400);
    typeInto(el, prompt);
    await sleep(300);

    const typed = (el.value || el.innerText || '').trim();
    if (!typed) {
      post('bl-error', { message: 'Could not put the question into the ChatGPT box.' });
      return;
    }

    if (stopButton()) {
      post('bl-error', { message: 'ChatGPT is still answering the last message. Wait for it, then try again.' });
      return;
    }

    const before = readAnswer();
    await pressSend(el);

    let sent = '';
    const deadline = Date.now() + 180000;
    let stableSince = 0;
    const beat = setInterval(() => {
      try { chrome.runtime.sendMessage({ type: 'bl-debug', data: { stage: 'alive' } }); } catch { /* tab closing */ }
    }, 8000);

    while (Date.now() < deadline) {
      if (cancelled) {
        clearInterval(beat);
        stopButton()?.click();
        post('bl-done', { text: sent, cancelled: true });
        return;
      }
      await sleep(350);

      const answer = readAnswer();
      if (answer && answer !== before && answer.length > sent.length) {
        post('bl-delta', { text: answer });
        sent = answer;
        stableSince = 0;
      }

      if (!stopButton() && sent) {
        if (!stableSince) stableSince = Date.now();
        else if (Date.now() - stableSince > 1400) break;
      } else {
        stableSince = 0;
      }
    }

    clearInterval(beat);
    post('bl-done', { text: sent, conversationId: conversationId() });
  };
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === 'bl-ask') {
      ask(message).catch((error) => {
        try {
          chrome.runtime.sendMessage({ type: 'bl-error', id: message.id, message: error.message });
        } catch { /* tab closing */ }
      });
      respond({ ok: true });
      return true;
    }
    if (message?.type === 'bl-cancel') {
      cancelled = true;
      respond({ ok: true });
      return true;
    }
    return false;
  });
})();
