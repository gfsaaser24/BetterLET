// The LowEndTalk toolkit. Read only. Every read is signed out and paced, as DESIGN.md asks.
import { parseList, parseThread, parseProfile, parseCategories } from './parse.js';

const SITES = {
  let: { base: 'https://lowendtalk.com', name: 'LowEndTalk' },
  les: { base: 'https://lowendspirit.com', name: 'LowEndSpirit' },
};

const BACKOFF_KEY = 'bl.assistant.backoff';
const siteOf = (args) => SITES[args?.site === 'les' ? 'les' : 'let'];

let lastAt = 0;
let gap = 1200;

export const setGap = (value) => {
  gap = Math.max(400, Math.min(8000, Number(value) || 1200));
};

const backoffUntil = async () => (await chrome.storage.local.get(BACKOFF_KEY))[BACKOFF_KEY] || 0;

const backOff = async () => {
  await chrome.storage.local.set({ [BACKOFF_KEY]: Date.now() + 10 * 60 * 1000 });
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One read at a time, spaced out. A block stops every tool for ten minutes. */
async function get(url) {
  if (Date.now() < (await backoffUntil())) {
    throw new Error('The forum asked us to slow down. Try again in ten minutes.');
  }
  const wait = Math.max(0, lastAt + gap - Date.now());
  if (wait) await pause(wait);

  let response;
  try {
    response = await fetch(url, {
      credentials: 'omit',
      redirect: 'follow',
      cache: 'no-store',
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
  } catch (error) {
    throw new Error(`Could not reach ${new URL(url).host}. ${error.message}`);
  } finally {
    lastAt = Date.now();
  }

  if (response.status === 429 || response.status === 503 || response.status === 403) {
    await backOff();
    throw new Error('The forum is rate limiting reads. Try again in ten minutes.');
  }
  if (!response.ok) throw new Error(`The forum returned ${response.status}.`);

  const html = await response.text();
  if (/<title>\s*Just a moment|cf_chl_opt/.test(html)) {
    await backOff();
    throw new Error('Cloudflare stopped the read. Open the forum in a tab once, then try again.');
  }
  return html;
}

const tools = {
  async search_threads(args) {
    const site = siteOf(args);
    const query = String(args?.query || '').trim();
    if (!query) throw new Error('search_threads needs a query.');

    const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 2);
    const slug = String(args?.category || '').trim().replace(/^\/+|\/+$/g, '');
    const pages = [1, 2, 3, 4];
    const found = new Map();

    for (const page of pages) {
      const path = slug ? `/categories/${encodeURIComponent(slug)}` : '/discussions';
      const url = `${site.base}${path}${page > 1 ? `/p${page}` : ''}`;
      try {
        const parsed = parseList(await get(url), site.base);
        for (const thread of parsed.threads) found.set(thread.url, thread);
      } catch (error) {
        if (!found.size) throw error;
        break;
      }
      if (found.size >= 80) break;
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
      scanned: found.size,
      matches: scored.slice(0, 12).map((item) => item.thread),
      note: scored.length
        ? 'Titles only. Open a thread to read what people actually said.'
        : 'No title matched. Try fewer words, a category, or list_threads.',
    };
  },

  async list_threads(args) {
    const site = siteOf(args);
    const page = Math.max(1, Math.min(3, Number(args?.page) || 1));
    const slug = String(args?.category || '').trim().replace(/^\/+|\/+$/g, '');
    const path = slug ? `/categories/${encodeURIComponent(slug)}` : '/discussions';
    const url = `${site.base}${path}${page > 1 ? `/p${page}` : ''}`;
    const parsed = parseList(await get(url), site.base);
    return {
      site: site.name,
      category: slug || 'all',
      page,
      url,
      threads: parsed.threads.slice(0, 20),
      next: parsed.next,
    };
  },

  async read_thread(args) {
    const site = siteOf(args);
    const id = String(args?.id || '').match(/\d+/)?.[0];
    if (!id) throw new Error('read_thread needs a thread id.');
    const url = `${site.base}/discussion/${id}`;
    const thread = parseThread(await get(url), url);
    return {
      site: site.name,
      id,
      title: thread.title,
      category: thread.category,
      url,
      replies: thread.replies,
      views: thread.views,
      posts: thread.posts.slice(0, 8),
      next: thread.next,
    };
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
      url,
      facts: profile.facts,
      threads: profile.threads,
    };
  },

  async categories(args) {
    const site = siteOf(args);
    const url = `${site.base}/categories`;
    return {
      site: site.name,
      url,
      categories: parseCategories(await get(url), site.base).slice(0, 40),
    };
  },
};

export const TOOL_NAMES = Object.keys(tools);

export async function runTool(name, args) {
  const tool = tools[name];
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool(args || {});
}
