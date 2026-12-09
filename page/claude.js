// Talks to Claude from its own page, so the browser's cookies apply and CORS never
// enters the picture. Streams deltas back to the panel. No cookie is ever read or sent.
(() => {
  if (globalThis.__blClaudePage) return;
  globalThis.__blClaudePage = true;

  let conversationId = null;
  let currentAbort = null;

  const TOOLS = [
    {
      name: 'search_threads',
      description: 'Search recent LowEndTalk or LowEndSpirit threads by title.',
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to look for in thread titles.' },
          category: { type: 'string', description: 'Category slug, for example offers.' },
          startPage: { type: 'number', description: 'First listing page to scan, 1 to 6.' },
          pages: { type: 'number', description: 'How many listing pages to scan, 1 to 6.' },
          site: { type: 'string', enum: ['let', 'les'], description: 'let is LowEndTalk, les is LowEndSpirit.' },
        },
        required: ['query'],
      },
    },
    {
      name: 'list_threads',
      description: 'List the newest threads, or the newest threads in one category.',
      input_schema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: 'Category slug, for example offers.' },
          page: { type: 'number', description: '1 to 3.' },
          site: { type: 'string', enum: ['let', 'les'] },
        },
      },
    },
    {
      name: 'read_thread',
      description: 'Read one thread and its first posts.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Thread id.' },
          page: { type: 'number', description: 'Post page, 1 to 6.' },
          site: { type: 'string', enum: ['let', 'les'] },
        },
        required: ['id'],
      },
    },
    {
      name: 'read_user',
      description: 'Read a member profile.',
      input_schema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Member name.' },
          site: { type: 'string', enum: ['let', 'les'] },
        },
        required: ['name'],
      },
    },
    {
      name: 'categories',
      description: 'List the forum categories.',
      input_schema: {
        type: 'object',
        properties: { site: { type: 'string', enum: ['let', 'les'] } },
      },
    },
  ];

  const post = (type, id, data = {}) => {
    try { chrome.runtime.sendMessage({ type, id, ...data }); } catch { /* tab closing */ }
  };

  const note = (stage, data = {}) => {
    try { chrome.runtime.sendMessage({ type: 'bl-debug', data: { stage, ...data } }); } catch { /* tab closing */ }
  };

  const json = async (path, options = {}) => {
    const response = await fetch(path, {
      credentials: 'include',
      cache: 'no-store',
      ...options,
      headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Claude returned ${response.status}. ${body.slice(0, 120)}`);
    }
    return response.json();
  };

  const organization = async () => {
    const data = await json('/api/bootstrap');
    const memberships = data?.account?.memberships;
    const organizations = Array.isArray(memberships)
      ? memberships.map((item) => item?.organization).filter(Boolean)
      : (data?.organizations || data?.account?.organizations || []);
    if (!organizations.length) throw new Error('Claude did not return an organization. Sign in at claude.ai once.');
    const withChat = organizations.find((item) => (item?.capabilities || []).includes('chat'));
    return (withChat || organizations[0]).uuid;
  };

  const fetchModels = async () => {
    const org = await organization();
    const data = await json(`/api/organizations/${org}/model_selector/chat`);
    const config = (data.model_selector_config || []).find((item) => item?.id === 'chat');
    return (config?.models || [])
      .filter((item) => item?.id && !item.disabled && !item.disabled_reason && !item.inactive && item.is_available !== false)
      .filter((item) => !/fable/i.test(`${item.id} ${item.name || ''}`))
      .map((item) => ({ id: item.id, name: item.name || item.id }));
  };

  const modelList = async (id) => {
    try {
      post('bl-models', id, { models: await fetchModels() });
    } catch (error) {
      post('bl-models', id, { models: [], error: error.message });
    }
  };

  const start = async (org) => {
    const uuid = crypto.randomUUID();
    const data = await json(`/api/organizations/${org}/chat_conversations`, {
      method: 'POST',
      body: JSON.stringify({ uuid, name: '', is_temporary: true }),
    });
    note('created', { temp: data?.is_temporary === true, keys: Object.keys(data || {}).join(',') });
    return uuid;
  };

  const ask = async ({ id, prompt, model: requestedModel }) => {
    const post2 = (type, data = {}) => post(type, id, data);
    currentAbort = new AbortController();
    try {
      const org = await organization();
      let model = requestedModel;
      if (!model) {
        const list = await fetchModels().catch(() => []);
        model = list.find((item) => item.id === 'claude-opus-5-5')?.id || list[0]?.id || 'claude-opus-5-5';
      }
      if (!conversationId) conversationId = await start(org);

      const response = await fetch(`/api/organizations/${org}/chat_conversations/${conversationId}/completion`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        signal: currentAbort.signal,
        headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt,
          model,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          attachments: [],
          files: [],
          rendering_mode: 'messages',
          tools: [],
        }),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(`Claude returned ${response.status}. ${body.slice(0, 160)}`);
      }
      const type = response.headers.get('content-type') || '';
      note('open', { status: response.status, type });
      if (!type.includes('text/event-stream')) {
        throw new Error('Claude sent an unexpected reply. Reload the Claude tab and try again.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let sent = '';
      let events = 0;
      let first = true;
      let native = null;
      let nativeJson = '';
      const usage = { in: 0, out: 0 };

      const beat = setInterval(() => note('alive', { len: sent.length, events }), 8000);

      const handle = (line) => {
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let event;
        try { event = JSON.parse(payload); } catch { return; }
        events += 1;
        if (first) {
          first = false;
          note('event', { keys: Object.keys(event).join(','), sample: JSON.stringify(event).slice(0, 200) });
        }

        const append = (chunk) => {
          if (!chunk) return;
          sent += chunk;
          post2('bl-delta', { text: sent });
        };

        if (typeof event.completion === 'string') {
          append(event.completion);
          return;
        }
        const delta = event.delta;
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          append(delta.text);
          return;
        }
        if (event.type === 'content_block_start' && event.content_block?.type === 'text') {
          append(event.content_block.text);
          return;
        }
        if (event.type === 'message_start' && Array.isArray(event.message?.content)) {
          for (const block of event.message.content) {
            if (block?.type === 'text') append(block.text);
          }
        }
        if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
          native = { name: event.content_block.name, args: event.content_block.input || {} };
          nativeJson = '';
          return;
        }
        if (event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta') {
          nativeJson += event.delta.partial_json || '';
          return;
        }
        if (event.type === 'content_block_stop' && native) {
          try { if (nativeJson) native.args = JSON.parse(nativeJson); } catch { /* keep the partial */ }
          note('native-tool', { name: native.name, args: JSON.stringify(native.args).slice(0, 120) });
          return;
        }
        if (event.error?.message) throw new Error(event.error.message);

        const messageUsage = event.message?.usage;
        if (messageUsage) {
          if (typeof messageUsage.input_tokens === 'number') usage.in = messageUsage.input_tokens;
          if (typeof messageUsage.output_tokens === 'number') usage.out = messageUsage.output_tokens;
        }
        if (event.usage) {
          if (typeof event.usage.input_tokens === 'number') usage.in = event.usage.input_tokens;
          if (typeof event.usage.output_tokens === 'number') usage.out = event.usage.output_tokens;
        }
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

      clearInterval(beat);
      if (native?.name) {
        sent = JSON.stringify({ tool: native.name, args: native.args || {} });
      }
      note('usage', { in: usage.in, out: usage.out });
      post2('bl-done', { text: sent, usage });
    } catch (error) {
      if (error.name === 'AbortError') post2('bl-done', { text: '', usage });
      else post2('bl-error', { message: error.message });
    } finally {
      currentAbort = null;
    }
  };

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === 'bl-ask') {
      ask(message);
      respond({ ok: true });
      return true;
    }
    if (message?.type === 'bl-models') {
      modelList(message.id);
      respond({ ok: true });
      return true;
    }
    if (message?.type === 'bl-cancel') {
      currentAbort?.abort();
      respond({ ok: true });
      return true;
    }
    if (message?.type === 'bl-reset') {
      conversationId = null;
      respond({ ok: true });
      return true;
    }
    return false;
  });
})();
