// Runs on the sign-in page. It reports whether ChatGPT is signed in, so the panel can
// say so, and closes the tab once it is.
(() => {
  const frame = document.getElementById('page');

  // Reading inside the frame can be blocked, since it is another site. The frame's
  // address is always readable, so that is the main signal. Reading the box is a second.
  const signedIn = () => {
    let url = '';
    try { url = frame.contentWindow?.location?.href || ''; } catch { /* blocked */ }
    if (/chatgpt\.com\/(\?|$|c\/)/.test(url)) {
      try {
        return Boolean(frame.contentDocument?.querySelector('.ProseMirror[contenteditable="true"]'));
      } catch {
        return true;
      }
    }
    return false;
  };

  const report = () => {
    try { chrome.runtime.sendMessage({ type: 'bl-signin-report', signedIn: signedIn() }); } catch { /* worker asleep */ }
  };

  // Watch the frame. Once ChatGPT shows its message box, the person is signed in.
  const timer = setInterval(() => {
    report();
    if (signedIn()) {
      clearInterval(timer);
      setTimeout(() => window.close(), 1500);
    }
  }, 1000);
})();
