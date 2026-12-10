// Sign in with ChatGPT, for open-source apps. Runs on this machine only.
//
//   node companion/openai.mjs          sign in once, then serve on 1455
//   node companion/openai.mjs --login  sign in again, then serve
//
// Tokens stay in companion/openai.json. The extension never sees them.
// Spec: developers.openai.com/siwc/token-sharing-open-source
import { createServer } from 'node:http';
import { exec } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const STORE = join(HERE, 'openai.json');
const PORT = Number(process.env.BL_OPENAI_PORT || 1455);
const REDIRECT = `http://127.0.0.1:${PORT}/auth/callback`;
const SCOPE = 'openid profile email offline_access chatgpt.tokens.use.direct resource.invoke';
const RESOURCE = 'https://api.openai.com/v1';
const AUTHORIZE = 'https://auth.openai.com/api/accounts/authorize';
const TOKEN = 'https://auth.openai.com/api/accounts/oauth/token';

const base64url = (buffer) =>
  buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const read = () => {
  try {
    return JSON.parse(readFileSync(STORE, 'utf8'));
  } catch {
    return null;
  }
};

const write = (value) => {
  mkdirSync(HERE, { recursive: true });
  writeFileSync(STORE, JSON.stringify(value, null, 2), { mode: 0o600 });
};

const record = () => {
  const saved = read();
  if (!saved) return null;
  if (!saved.extAgentHostId) saved.extAgentHostId = `urn:uuid:${randomUUID()}`;
  return saved;
};

const pending = new Map();

const refresh = async (saved) => {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: saved.clientId,
    refresh_token: saved.refreshToken,
    resource: RESOURCE,
  });
  const response = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) return null;
  const data = await response.json();
  const next = {
    ...saved,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || saved.refreshToken,
    idToken: data.id_token || saved.idToken,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  write(next);
  return next;
};

const token = async () => {
  const saved = record();
  if (!saved?.accessToken) return null;
  if (Date.now() < (saved.expiresAt || 0) - 60_000) return saved.accessToken;
  const next = await refresh(saved).catch(() => null);
  return next?.accessToken || null;
};

const loginUrl = (saved) => {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  const state = base64url(randomBytes(16));
  const nonce = base64url(randomBytes(16));
  pending.set(state, { verifier, nonce });

  const url = new URL(AUTHORIZE);
  url.searchParams.set('client_id', saved?.clientId || 'dynamic_agent_client');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', REDIRECT);
  url.searchParams.set('scope', SCOPE);
  url.searchParams.set('resource', RESOURCE);
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('ext_agent_host_id', saved?.extAgentHostId || `urn:uuid:${randomUUID()}`);
  if (!saved?.clientId) url.searchParams.set('agent_name_hint', 'BetterLET');
  return url.href;
};

const page = (title, note) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px system-ui;max-width:34rem;margin:12vh auto;padding:0 1.5rem">` +
  `<h1 style="font-size:1.4rem">${title}</h1><p>${note}</p></body>`;

const openBrowser = (url) => {
  const command =
    process.platform === 'win32' ? `start "" "${url}"` :
    process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(command, () => {});
};

const exchange = async (code, issuedClientId, verifier) => {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    client_id: issuedClientId,
    code_verifier: verifier,
    resource: RESOURCE,
  });
  const response = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Token exchange failed (${response.status}). ${text.slice(0, 200)}`);
  return JSON.parse(text);
};

const claims = (jwt) => {
  try {
    return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
};

const json = (response, status, value) => {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
};

const allowed = (request) => {
  const origin = String(request.headers.origin || '');
  if (origin && !/^(chrome|moz)-extension:\/\//.test(origin)) return false;
  if (request.method !== 'POST') return true;
  return String(request.headers['content-type'] || '').startsWith('application/json');
};

const readBody = (request) =>
  new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Body is not JSON.')); } });
    request.on('error', reject);
  });

const firstModel = async (access) => {
  const upstream = await fetch(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${access}` } });
  const data = await upstream.json().catch(() => ({}));
  return (data.models || []).find((item) => item.visibility === 'list')?.slug || 'gpt-6.1-sol';
};

const server = createServer(async (request, response) => {
  if (!allowed(request)) return json(response, 403, { error: 'Forbidden.' });
  const url = new URL(request.url || '/', `http://127.0.0.1:${PORT}`);

  if (url.pathname === '/health') {
    const saved = record();
    return json(response, 200, {
      ok: true,
      signedIn: Boolean(saved?.accessToken),
      email: saved?.email || '',
    });
  }

  if (url.pathname === '/login') {
    const saved = record();
    if (saved && !saved.extAgentHostId) { saved.extAgentHostId = `urn:uuid:${randomUUID()}`; write(saved); }
    response.writeHead(302, { location: loginUrl(saved) });
    return response.end();
  }

  if (url.pathname === '/auth/callback') {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const issued = url.searchParams.get('client_id');
    const error = url.searchParams.get('error');
    try {
      if (error) throw new Error(url.searchParams.get('error_description') || error);
      const slot = pending.get(state);
      if (!slot) throw new Error('This sign-in link is stale. Open /login again.');
      pending.delete(state);
      const saved = record() || {};
      const clientId = issued || saved.clientId;
      if (!clientId || clientId === 'dynamic_agent_client') {
        throw new Error('OpenAI did not return a client id. Run /login again.');
      }
      const tokens = await exchange(code, clientId, slot.verifier);
      const idClaims = claims(tokens.id_token);
      write({
        email: idClaims.email || saved.email || '',
        subject: idClaims.sub || '',
        clientId,
        extAgentHostId: saved.extAgentHostId || `urn:uuid:${randomUUID()}`,
        idToken: tokens.id_token || '',
        accessToken: tokens.access_token || '',
        refreshToken: tokens.refresh_token || '',
        scopes: String(tokens.scope || '').split(' ').filter(Boolean),
        expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
        savedAt: new Date().toISOString(),
      });
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return response.end(page('Signed in', 'BetterLET can close this tab and use your ChatGPT plan.'));
    } catch (problem) {
      response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      return response.end(page('Sign-in failed', problem.message));
    }
  }

  if (url.pathname === '/models') {
    const access = await token();
    if (!access) return json(response, 401, { error: 'Not signed in. Open http://127.0.0.1:' + PORT + '/login' });
    const upstream = await fetch(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${access}` } });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return json(response, 502, { error: data?.error?.message || 'Model list failed.' });
    const models = (data.models || [])
      .filter((item) => item.visibility === 'list' && !/fable/i.test(item.slug || ''))
      .map((item) => ({ id: item.slug, name: item.display_name || item.slug }));
    return json(response, 200, { models });
  }

  if (url.pathname === '/ask' && request.method === 'POST') {
    const access = await token();
    if (!access) return json(response, 401, { error: 'Not signed in. Open http://127.0.0.1:' + PORT + '/login' });
    try {
      const body = await readBody(request);
      if (!body?.prompt) return json(response, 400, { error: 'prompt is required.' });
      const upstream = await fetch(`${RESOURCE}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({
          model: body.model || (await firstModel(access)),
          store: false,
          stream: true,
          input: [{ role: 'user', content: [{ type: 'input_text', text: String(body.prompt) }] }],
        }),
      });
      if (!upstream.ok) {
        const text = await upstream.text().catch(() => '');
        return json(response, 502, { error: `OpenAI returned ${upstream.status}. ${text.slice(0, 200)}` });
      }
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let text = '';
      const usage = { in: 0, out: 0 };
      const handle = (line) => {
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let event;
        try { event = JSON.parse(payload); } catch { return; }
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') text += event.delta;
        const u = event.response?.usage;
        if (u) { usage.in = u.input_tokens || usage.in; usage.out = u.output_tokens || usage.out; }
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) !== -1) {
          const chunk = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          for (const line of chunk.split('\n')) handle(line);
        }
      }
      for (const line of buffer.split('\n')) handle(line);
      if (!text) return json(response, 502, { error: 'OpenAI sent an empty reply.' });
      return json(response, 200, { text, usage });
    } catch (problem) {
      return json(response, 502, { error: problem.message });
    }
  }

  return json(response, 404, { error: 'Not found.' });
});

server.listen(PORT, '127.0.0.1', () => {
  const saved = record();
  console.log(`ChatGPT companion on http://127.0.0.1:${PORT}`);
  if (saved?.accessToken) console.log(`Signed in as ${saved.email || 'a saved account'}.`);
  else {
    console.log('Not signed in. Opening the approval page.');
    openBrowser(`http://127.0.0.1:${PORT}/login`);
  }
});
