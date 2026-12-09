// The LowEndTalk toolkit. Read only. Every read is signed out and paced, as DESIGN.md asks.
import { parseList, parseSearch, parseThread, parseProfile, parseCategories } from './parse.js';

const SITES = {
  let: { base: 'https://lowendtalk.com', name: 'LowEndTalk' },
  les: { base: 'https://lowendspirit.com', name: 'LowEndSpirit' },
};

const BACKOFF_KEY = 'bl.assistant.backoff2';
const BACKOFF_MS = 2 * 60 * 1000;
const siteOf = (args) => SITES[args?.site === 'les' ? 'les' : 'let'];

let lastAt = 0;
let gap = 1200;

export const setGap = (value) => {
  gap = Math.max(400, Math.min(8000, Number(value) || 1200));
};

const backoffUntil = async () => (await chrome.storage.local.get(BACKOFF_KEY))[BACKOFF_KEY] || 0;

const backOff = async () => {
  await chrome.storage.local.set({ [BACKOFF_KEY]: Date.now() + BACKOFF_MS });
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One read at a time, spaced out. Only a Cloudflare challenge stops every tool. */
async function get(url, { session = false } = {}) {
  if (Date.now() < (await backoffUntil())) {
    throw new Error('The forum asked us to slow down. Try again in a few minutes.');
  }
  const wait = Math.max(0, lastAt + gap - Date.now());
  if (wait) await pause(wait);

  const options = {
    credentials: session ? 'include' : 'omit',
    redirect: 'follow',
    cache: 'no-store',
    headers: { accept: 'text/html,application/xhtml+xml' },
  };

  let response;
  try {
    response = await fetch(url, options);
    // One retry after a short pause, so a single 429 does not poison the session.
    if (response.status === 429) {
      await pause(2500);
      response = await fetch(url, options);
    }
  } catch (error) {
    throw new Error(`Could not reach ${new URL(url).host}. ${error.message}`);
  } finally {
    lastAt = Date.now();
  }

  const html = await response.text().catch(() => '');
  if (/<title>\s*Just a moment|cf_chl_opt/.test(html)) {
    await backOff();
    throw new Error('Cloudflare stopped the read. Open the forum in a tab once, then try again.');
  }
  if (response.status === 429) throw new Error('The forum is rate limiting reads. Wait a moment, then try again.');
  if (!response.ok) throw new Error(`The forum returned ${response.status}.`);
  return html;
}

const MAX_PAGE = 6;

const compactThread = (thread) => ({
  id: thread.id,
  title: thread.title,
  replies: thread.replies,
  ...(thread.startedAt ? { started: thread.startedAt } : {}),
  lastAt: thread.lastAt,
});

const tools = {
  async search_threads(args) {
    const site = siteOf(args);
    const query = String(args?.query || '').trim();
    if (!query) throw new Error('search_threads needs a query.');

    const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 2);
    const slug = String(args?.category || '').trim().replace(/^\/+|\/+$/g, '');
    const startPage = Math.max(1, Math.min(MAX_PAGE, Number(args?.startPage) || 1));
    const pages = Math.max(1, Math.min(MAX_PAGE, Number(args?.pages) || 4));
    const endPage = Math.min(MAX_PAGE, startPage + pages - 1);
    const found = new Map();
    let scannedPages = 0;

    for (let page = startPage; page <= endPage; page++) {
      const path = slug ? `/categories/${encodeURIComponent(slug)}` : '/discussions';
      const url = `${site.base}${path}${page > 1 ? `/p${page}` : ''}`;
      try {
        const parsed = parseList(await get(url), site.base);
        scannedPages += 1;
        for (const thread of parsed.threads) found.set(thread.url, thread);
      } catch (error) {
        if (!found.size) throw error;
        break;
      }
      if (found.size >= 120) break;
    }

    const scored = [...found.values()]
      .map((thread) => {
        const haystack = `${thread.title} ${thread.category}`.toLowerCase();
        return { thread, score: words.filter((word) => haystack.includes(word)).length };
      })
      .filter((item) => item.score > 0)
      .sort((left, right) => right.score - left.score || String(right.thread.lastAt).localeCompare(String(left.thread.lastAt)));

    return {
      site: site.name,
      query,
      scannedPages,
      nextPage: endPage < MAX_PAGE ? endPage + 1 : null,
      matches: scored.slice(0, 12).map((item) => compactThread(item.thread)),
      note: scored.length
        ? 'Titles only. Open a thread to read posts.'
        : 'No title matched. Try fewer words, another category, or list_threads.',
    };
  },

  async list_threads(args) {
    const site = siteOf(args);
    const page = Math.max(1, Math.min(MAX_PAGE, Number(args?.page) || 1));
    const slug = String(args?.category || '').trim().replace(/^\/+|\/+$/g, '');
    const path = slug ? `/categories/${encodeURIComponent(slug)}` : '/discussions';
    const url = `${site.base}${path}${page > 1 ? `/p${page}` : ''}`;
    const parsed = parseList(await get(url), site.base);
    return {
      site: site.name,
      category: slug || 'all',
      page,
      nextPage: parsed.nextPage,
      threads: parsed.threads.slice(0, 20).map(compactThread),
    };
  },

  /** Searches post bodies, not titles. This is how a plan like "2 GB" is found. */
  async search_posts(args) {
    const site = siteOf(args);
    const query = String(args?.query || '').trim();
    if (!query) throw new Error('search_posts needs a query.');

    const page = Math.max(1, Math.min(MAX_PAGE, Number(args?.page) || 1));
    const mode = args?.mode === 'threads' ? 'discussions' : 'comments';
    const days = Number(args?.days) || 7;
    const filter = days <= 1 ? 'd' : days <= 7 ? 'w' : days <= 31 ? 'm' : 'y';
    const params = new URLSearchParams({
      Search: query,
      SearchMode: mode,
      DateFilter: filter,
      Sort: 'date',
    });
    if (args?.category) params.set('CategoryID', String(args.category));
    if (page > 1) params.set('Page', String(page));

    const url = `${site.base}/search?${params.toString()}`;
    // The forum serves search only to a signed-in session, so this one read uses it.
    const parsed = parseSearch(await get(url, { session: true }), url);
    return {
      site: site.name,
      query,
      page,
      results: parsed.results.slice(0, 15).map((item) => ({
        title: item.title,
        url: item.url,
        at: item.date,
        snippet: (item.summary || '').slice(0, 260),
      })),
      note: parsed.results.length
        ? 'Snippets only. Open the thread for the full post and terms.'
        : 'No post matched. Try a shorter term or a wider date range.',
    };
  },

  async read_thread(args) {
    const site = siteOf(args);
    const id = String(args?.id || '').match(/\d+/)?.[0];
    if (!id) throw new Error('read_thread needs a thread id.');
    const page = Math.max(1, Math.min(MAX_PAGE, Number(args?.page) || 1));
    const url = `${site.base}/discussion/${id}${page > 1 ? `/p${page}` : ''}`;
    const thread = parseThread(await get(url), url);
    return {
      site: site.name,
      id,
      page,
      title: thread.title,
      started: thread.posts[0]?.at || '',
      nextPage: thread.nextPage,
      posts: thread.posts.slice(0, 8).map((post) => ({
        author: post.author,
        at: post.at,
        body: post.body.slice(0, 700),
        ...(post.links?.length ? { links: post.links } : {}),
      })),
    };
  },

  /** Compare offers in one round: the title, the start date and the first post of each. */
  async open_threads(args) {
    const site = siteOf(args);
    const raw = Array.isArray(args?.ids) ? args.ids : [args?.ids];
    const ids = [...new Set(raw
      .map((value) => String(value ?? '').match(/\d+/)?.[0])
      .filter(Boolean))].slice(0, 3);
    if (!ids.length) throw new Error('open_threads needs one to three thread ids.');

    const threads = [];
    for (const id of ids) {
      const url = `${site.base}/discussion/${id}`;
      try {
        const thread = parseThread(await get(url), url);
        const first = thread.posts[0] || {};
        threads.push({
          id,
          title: thread.title,
          started: first.at || '',
          first: (first.body || '').slice(0, 700),
          ...(first.links?.length ? { links: first.links } : {}),
        });
      } catch (error) {
        threads.push({ id, error: error.message });
      }
    }
    return { site: site.name, threads };
  },

  async read_user(args) {
    const site = siteOf(args);
    const name = String(args?.name || '').trim().replace(/^@/, '');
    if (!name) throw new Error('read_user needs a name.');
    const url = `${site.base}/profile/${encodeURIComponent(name)}`;
    const profile = parseProfile(await get(url), url);
    return {
      site: site.name,
      name: profile.name || name,
      facts: profile.facts,
      threads: profile.threads.slice(0, 5).map((thread) => ({ title: thread.title, url: thread.url })),
    };
  },

  async categories(args) {
    const site = siteOf(args);
    const url = `${site.base}/categories`;
    return {
      site: site.name,
      categories: parseCategories(await get(url), site.base).slice(0, 30).map((category) => ({
        name: category.name,
        threads: category.threads,
      })),
    };
  },
};

export const TOOL_NAMES = Object.keys(tools);

export async function runTool(name, args) {
  const tool = tools[name];
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool(args || {});
}
