// Reads LowEndTalk and LowEndSpirit through their own JSON API (Vanilla v2),
// called from inside the open forum tab. One page, no new tab, no HTML guessing.
import { parseList, parseThread } from './parse.js';
import { htmlToText, htmlImages } from './util.js';

const SITES = {
  let: { base: 'https://lowendtalk.com', name: 'LowEndTalk' },
  les: { base: 'https://lowendspirit.com', name: 'LowEndSpirit' },
};

const siteOf = (args) => SITES[args?.site === 'les' ? 'les' : 'let'];

const api = async (path) => {
  const result = await chrome.runtime.sendMessage({ type: 'bl-forum-api', path });
  if (!result) throw new Error('The assistant worker did not answer.');
  if (result.error) throw new Error(String(result.error).slice(0, 180));
  return result.data;
};

const kindOf = (url) => {
  if (/\/discussion\/\d+/.test(url)) return 'thread';
  if (/\/categories|\/discussions|\/p\d+/.test(url)) return 'list';
  return 'other';
};

const records = (data) => (Array.isArray(data) ? data : data?.records || data?.data || []);

// Kept so the settings panel still loads.
export const setGap = () => {};

const tools = {
  /** The page in this window, already loaded. Free: no request. */
  async read_page() {
    const opened = await chrome.runtime.sendMessage({ type: 'bl-open-page' });
    if (!opened) throw new Error('The assistant worker did not answer.');
    if (opened.error) throw new Error(opened.error);

    const kind = kindOf(opened.url);

    if (kind === 'thread') {
      const id = Number(opened.url.match(/discussion\/(\d+)/)?.[1]) || 0;
      return tools.read_thread({ id });
    }

    if (kind === 'list') {
      const list = parseList(opened.html, opened.url);
      return {
        kind: 'list',
        url: opened.url,
        threads: list.threads.slice(0, 40).map((thread) => ({
          id: thread.id,
          title: thread.title,
          author: thread.author,
          replies: thread.replies,
          started: thread.startedAt || '',
          lastAt: thread.lastAt,
        })),
        note: 'A listing holds titles only. Open a thread, or use read_thread with an id.',
      };
    }

    return { kind: 'other', url: opened.url, note: 'This tab is not a forum page.' };
  },

  /** Searches post bodies, newest first, inside the date window. */
  async search_posts(args) {
    const query = String(args?.query || '').trim();
    if (!query) throw new Error('search_posts needs a query.');
    const days = Math.max(1, Math.min(365, Number(args?.days) || 7));
    const category = String(args?.category || '').trim();
    const offers = args?.offers === true || /offers/i.test(category);
    const params = new URLSearchParams({ query, limit: '50', sort: '-dateInserted' });
    if (offers) params.set('categoryID', '2');
    const data = await api(`/api/v2/search?${params.toString()}`);
    const cutoff = Date.now() - days * 86400000;

    // One thread can have many hits. Keep the newest hit per thread, and say how many there were.
    const byThread = new Map();
    for (const item of records(data)) {
      if (item.dateInserted && Date.parse(item.dateInserted) < cutoff) continue;
      const id = item.discussionID || 0;
      if (!id) continue;
      const prior = byThread.get(id);
      if (!prior || String(item.dateInserted) > String(prior.at)) {
        byThread.set(id, {
          discussionId: id,
          title: String(item.name || '').replace(/^Re:\s*/i, ''),
          at: item.dateInserted || '',
          text: (item.bodyPlainText || htmlToText(item.body)).slice(0, 500),
          hits: prior ? prior.hits : 1,
        });
      } else {
        prior.hits += 1;
      }
    }

    const hits = [...byThread.values()].slice(0, 15);
    return {
      query,
      days,
      scope: offers ? 'Offers' : 'All categories',
      hits,
      note: hits.length
        ? 'One snippet per thread. Call read_thread on the ids that look like offers. A snippet from a buyer is not an offer.'
        : 'No post in this window matched. Try another spelling ("2GB", "2 GB", "2048MB"), or more days.',
    };
  },

  /** One thread: the first post in full, its images, and the first comments. */
  async read_thread(args) {
    const site = siteOf(args);
    const id = Number(String(args?.id || '').match(/\d+/)?.[0]);
    if (!id) throw new Error('read_thread needs a thread id.');

    const thread = await api(`/api/v2/discussions/${id}`);
    if (!thread?.name) throw new Error(`Thread ${id} did not come back.`);

    const comments = await api(`/api/v2/comments?discussionID=${id}&limit=10`).catch(() => []);

    return {
      site: site.name,
      id,
      title: thread.name,
      author: thread.insertUser?.name || '',
      started: thread.dateInserted || '',
      url: `${site.base}/discussion/${id}`,
      post: htmlToText(thread.body),
      images: htmlImages(thread.body),
      comments: records(comments).slice(0, 10).map((comment) => ({
        author: comment.insertUser?.name || '',
        at: comment.dateInserted || '',
        body: htmlToText(comment.body).slice(0, 500),
      })),
    };
  },
  /** Any read-only API path, run in the open tab. GET only. */
  async forum_api(args) {
    const path = String(args?.path || '').trim();
    if (!path.startsWith('/api/v2/')) throw new Error('forum_api takes a path that starts with /api/v2/.');
    if (!/^\/api\/v2\/[A-Za-z0-9\-._~/]*(?:\?[A-Za-z0-9\-._~=&%+,]*)?$/.test(path)) {
      throw new Error('That path has characters this tool does not allow.');
    }
    if (/^\/api\/v2\/(authenticate|tokens|sessions)/i.test(path)) {
      throw new Error('That path is not a read.');
    }
    const data = await api(path);
    const json = JSON.stringify(data);
    return {
      path,
      bytes: json.length,
      // Whole for a single record, trimmed only for a long list.
      json: json.length > 40000 ? `${json.slice(0, 40000)}…` : json,
    };
  },
};

export const TOOL_NAMES = Object.keys(tools);

export async function runTool(name, args) {
  const tool = tools[name];
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool(args || {});
}
