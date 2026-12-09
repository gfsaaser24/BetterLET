// The only thing the panel asks the browser: is there a Claude session here?
// The cookie itself is never read into the panel.
const ORIGIN = 'https://claude.ai';

export async function hasSession() {
  try {
    const cookie = await chrome.cookies.get({ url: ORIGIN, name: 'sessionKey' });
    return Boolean(cookie?.value);
  } catch {
    return false;
  }
}
