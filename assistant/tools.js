// The LowEndTalk and LowEndSpirit toolkit. Every call runs inside the forum tab that is
// already open in this window, through the site's own JSON API, with the user's session.
// Nothing is truncated. A thread is returned whole.
import { htmlToText, htmlImages } from './util.js';

const SITES = {
  let: { base: 'https://lowendtalk.com', name: 'LowEndTalk' },
  les: { base: 'https://lowendspirit.com', name: 'LowEndSpirit' },
};

const siteOf = (args) => SITES[args?.site === 'les' ? 'les' : 'let'];
const idOf = (value) => Number(String(value ?? '').match(/\d+/)?.[0]) || 0;

const api = async (path) => {
  const result = await chrome.runtime.sendMessage({ type: 'bl-forum-api', path });
  if (!result) throw new Error('The assistant worker did not answer.');
  if (result.error) throw new Error(String(result.error).slice(0, 200));
  return result.data;
};

const records = (data) => (Array.isArray(data) ? data : []);

// Kept so the settings panel still loads. No pacing: every call is a page the site makes anyway.
export const setGap = () => {};

const tokensOf = (text) => Math.ceil(String(text || '').length / 4);

// One thread, whole. The same shape from every tool that returns a thread.
const wholeThread = async (site, discussion) => {
  const id = Number(discussion.discussionID || discussion.id) || 0;
  const body = discussion.body || '';
  const text = htmlToText(body);
  return {
    site: site.name,
    id,
    url: `${site.base}/discussion/${id}`,
    title: discussion.name || '',
    author: discussion.insertUser?.name || discussion.insertUser?.login || '',
    started: discussion.dateInserted || '',
    post: text,
    images: htmlImages(body),
    tokens: tokensOf(text),
  };
};

// A page the site delivers whole, read as text in the forum tab.
const page = async (path) => {
  const result = await chrome.runtime.sendMessage({ type: 'bl-forum-page', path });
  if (!result) throw new Error('The assistant worker did not answer.');
  if (result.error) throw new Error(String(result.error).slice(0, 200));
  const text = String(result.text || '');
  return { url: result.url, text, tokens: tokensOf(text) };
};

const tools = {
  /** Your private message inbox: who wrote, the first line, how many messages, when. */
  async inbox() {
    const rows = records(await api('/api/v2/conversations?limit=50'));
    return {
      conversations: rows.map((c) => ({
        id: c.conversationID,
        url: c.url,
        with: c.name || '',
        last: htmlToText(c.body || c.excerpt || ''),
        at: c.dateInserted || '',
        messages: c.countMessages,
        unread: c.countUnread || 0,
      })),
    };
  },

  /** One conversation, with every message. id is the number in the inbox link. */
  async read_conversation(args) {
    const id = idOf(args?.id);
    if (!id) throw new Error('read_conversation needs a conversation id.');
    return page(`/messages/${id}`);
  },

  /** Your unread counts: notifications and private messages. The site has no page for
   *  notifications, so the counts come from the signed-in member's own record. */
  async notifications() {
    const me = await api('/api/v2/users/me');
    return {
      notifications: me.countUnreadNotifications ?? 0,
      messages: me.countUnreadConversations ?? 0,
      threads: me.countDiscussions ?? 0,
      comments: me.countComments ?? 0,
    };
  },

  /** The threads you bookmarked, each with its whole first post. */
  async bookmarks(args) {
    const site = siteOf(args);
    const limit = Math.min(100, idOf(args?.limit) || 30);
    const me = await api('/api/v2/users/me');
    const rows = records(await api(`/api/v2/discussions?bookmarkUserID=${me.userID}&limit=${limit}`));
    return {
      site: site.name,
      bookmarks: await Promise.all(rows.map((item) => wholeThread(site, item))),
    };
  },

  /** The provider directory: each provider, its representative, its offers and votes. */
  async providers(args) {
    const query = String(args?.search || '').trim();
    return page(query ? `/providers?search=${encodeURIComponent(query)}` : '/providers');
  },

  /** Who helps most, and the top offers, for a period. */
  async leaderboard(args) {
    const period = ['week', 'month', 'quarter', 'year', 'all'].includes(args?.period) ? args.period : 'month';
    const map = { week: 'Past+week', month: 'Past+month', quarter: 'Past+3+months', year: 'Past+year', all: 'All+time' };
    return page(`/leaderboard?range=${map[period]}`);
  },

  /** Any other page of the forum, as text. */
  async read_forum_page(args) {
    const path = String(args?.path || '').trim();
    if (!path.startsWith('/')) throw new Error('read_forum_page takes a path that starts with /.');
    return page(path);
  },

  /** The forum page open in this window. On a thread, the whole first post. */
  async read_page() {
    const opened = await chrome.runtime.sendMessage({ type: 'bl-open-page' });
    if (!opened) throw new Error('The assistant worker did not answer.');
    if (opened.error) throw new Error(opened.error);

    const id = idOf(String(opened.url || '').match(/\/discussion\/(\d+)/)?.[1] || '');
    const site = /lowendspirit\.com/.test(opened.url) ? SITES.les : SITES.let;
    if (id) return wholeThread(site, await api(`/api/v2/discussions/${id}`));

    return {
      url: opened.url,
      note: 'This tab is not a thread. Open a thread, or call list_threads or search_posts.',
    };
  },

  /** Newest threads, or one category's. page is 1 based. The window is applied to each
   *  thread's start date: "days" counts back from today, or give "from" and "to" dates. */
  async list_threads(args) {
    const site = siteOf(args);
    const page = idOf(args?.page) || 1;
    const limit = Math.min(100, idOf(args?.limit) || 30);
    const slug = String(args?.category || '').trim().replace(/^\/+|\/+$/g, '');
    const params = new URLSearchParams({ limit: String(limit), page: String(page) });
    if (slug) {
      // categoryID is a number. Accept a name, a slug or a number, and look the id up.
      const known = records(await api('/api/v2/categories?limit=100'));
      const wanted = slug.toLowerCase();
      const match = known.find((c) => String(c.categoryID) === slug)
        || known.find((c) => String(c.urlcode || '').toLowerCase() === wanted)
        || known.find((c) => String(c.name || '').toLowerCase() === wanted);
      params.set('categoryID', String(match?.categoryID ?? slug));
    }
    const data = await api(`/api/v2/discussions?${params.toString()}`);

    const day = 86400000;
    const parseDay = (text) => {
      const match = String(text || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
    };
    const today = new Date();
    const midnight = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    const fromExact = parseDay(args?.from);
    const toExact = parseDay(args?.to);
    const days = Math.max(1, Math.min(3650, idOf(args?.days) || 7));
    const from = Number.isFinite(fromExact) ? fromExact : midnight - (days - 1) * day;
    const to = Number.isFinite(toExact) ? toExact + day : midnight + day;

    const threads = await Promise.all(records(data).map((item) => wholeThread(site, item)));
    const inWindow = threads.filter((thread) => {
      const started = Date.parse(thread.started || '');
      return Number.isFinite(started) && started >= from && started < to;
    });
    const fromText = new Date(from).toISOString().slice(0, 10);
    const toText = new Date(to - day).toISOString().slice(0, 10);
    return {
      site: site.name,
      category: slug || 'all',
      page,
      from: fromText,
      to: toText,
      threads: inWindow,
      note: inWindow.length
        ? `Threads started from ${fromText} to ${toText}, out of ${threads.length} read on this page.`
        : `None of the ${threads.length} threads on this page started from ${fromText} to ${toText}. Try an earlier page, or widen the window with "days".`,
    };
  },

  /** Searches post bodies. offers:true keeps the search to the Offers category. */
  async search_posts(args) {
    const site = siteOf(args);
    const query = String(args?.query || '').trim();
    if (!query) throw new Error('search_posts needs a query.');
    // The window is counted back from today. "days" is how far back; "from" and "to" are
    // exact dates in the form 2026-11-26, for when the person names them.
    const day = 86400000;
    const parseDay = (text) => {
      const match = String(text || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : NaN;
    };
    const today = new Date();
    const midnight = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    const fromExact = parseDay(args?.from);
    const toExact = parseDay(args?.to);
    const days = Math.max(1, Math.min(3650, idOf(args?.days) || 7));
    const from = Number.isFinite(fromExact) ? fromExact : midnight - (days - 1) * day;
    const to = Number.isFinite(toExact) ? toExact + day : midnight + day;
    const params = new URLSearchParams({ query, limit: String(Math.min(100, idOf(args?.limit) || 50)), sort: '-dateInserted' });
    if (args?.offers === true) params.set('categoryID', '2');

    // A search hit is usually a comment inside a thread, so the hit's own date says nothing
    // about when the deal was posted. Every hit is collected first.
    const byThread = new Map();
    for (const item of records(await api(`/api/v2/search?${params}`))) {
      const id = idOf(item.discussionID);
      if (!id) continue;
      const prior = byThread.get(id);
      if (!prior || String(item.dateInserted) > String(prior.at)) {
        byThread.set(id, {
          id,
          title: String(item.name || '').replace(/^Re:\s*/i, ''),
          at: item.dateInserted || '',
          hit: (item.bodyPlainText || htmlToText(item.body)).slice(0, 600),
          hits: prior ? prior.hits + 1 : 1,
        });
      } else {
        prior.hits += 1;
      }
    }

    // Each thread is completed with its entire first post. The window is then applied to
    // the thread's own start date, which is the date the deal was posted.
    const results = [];
    const outside = [];
    for (const found of [...byThread.values()]) {
      let thread;
      try {
        thread = wholeThread(site, await api(`/api/v2/discussions/${found.id}`));
      } catch (error) {
        thread = { id: found.id, url: `${site.base}/discussion/${found.id}`, title: found.title, error: String(error.message).slice(0, 120) };
      }
      const started = Date.parse(thread.started || '');
      const inWindow = Number.isFinite(started) && started >= from && started < to;
      const entry = { ...thread, matched: found.hit, hits: found.hits };
      if (inWindow) results.push(entry);
      else outside.push({ id: thread.id, title: thread.title, started: thread.started || '' });
    }

    const fromText = new Date(from).toISOString().slice(0, 10);
    const toText = new Date(to - day).toISOString().slice(0, 10);
    return {
      site: site.name,
      query,
      from: fromText,
      to: toText,
      note: results.length
        ? `Threads started from ${fromText} to ${toText}. Each has its entire first post.`
        : `No thread was started from ${fromText} to ${toText}. Widen the window with "days", or give "from" and "to" dates.`,
      results,
      ...(outside.length ? { outsideWindow: outside.slice(0, 15) } : {}),
    };
  },

  /** One thread by id: the entire first post, who posted it, when, the link and its size. */
  async read_thread(args) {
    const site = siteOf(args);
    const id = idOf(args?.id);
    if (!id) throw new Error('read_thread needs a thread id.');
    return wholeThread(site, await api(`/api/v2/discussions/${id}`));
  },

  /** The comments of one thread, in order. */
  async read_comments(args) {
    const site = siteOf(args);
    const id = idOf(args?.discussionId ?? args?.id);
    if (!id) throw new Error('read_comments needs a thread id.');
    const page = idOf(args?.page) || 1;
    const limit = Math.min(100, idOf(args?.limit) || 30);
    return {
      site: site.name,
      discussionId: id,
      url: `${site.base}/discussion/${id}`,
      page,
      comments: records(await api(`/api/v2/comments?discussionID=${id}&limit=${limit}&page=${page}`)).map((c) => {
        const text = htmlToText(c.body);
        return {
          id: c.commentID,
          url: `${site.base}/discussion/comment/${c.commentID}#Comment_${c.commentID}`,
          author: c.insertUser?.name || '',
          at: c.dateInserted || '',
          post: text,
          tokens: tokensOf(text),
        };
      }),
    };
  },

  /** Every category with its counts. */
  async categories(args) {
    const site = siteOf(args);
    return {
      site: site.name,
      categories: records(await api(`/api/v2/categories?limit=100`)).map((c) => ({
        id: c.categoryID,
        name: c.name,
        url: c.url,
        slug: c.urlcode,
        description: c.description || '',
        threads: c.countDiscussions,
        comments: c.countComments,
        parent: c.parentCategoryID || null,
      })),
    };
  },

  /** One member by id or name. A name has no API address, so the member's profile page is
   *  loaded and read, the same way the extension's hover card does. */
  async read_user(args) {
    const site = siteOf(args);
    const name = String(args?.name || '').trim().replace(/^@/, '');
    const id = idOf(args?.id);
    if (!id && !name) throw new Error('read_user needs a name or an id.');

    if (id) {
      const found = await api(`/api/v2/users/${id}`);
      return {
        site: site.name,
        id: found.userID,
        name: found.name,
        url: found.url,
        joined: found.dateInserted || '',
        lastActive: found.dateLastActive || '',
        threads: found.countDiscussions,
        comments: found.countComments,
        posts: found.countPosts,
        visits: found.countVisits,
        points: found.points,
        banned: Boolean(found.banned),
      };
    }

    const profile = await chrome.runtime.sendMessage({ type: 'bl-forum-page', path: `/profile/${encodeURIComponent(name)}` });
    if (!profile) throw new Error('The assistant worker did not answer.');
    if (profile.error) throw new Error(String(profile.error).slice(0, 200));
    if (profile.status >= 400) throw new Error(`No member named ${name}.`);
    const html = profile.html || '';
    const doc = new DOMParser().parseFromString(html, 'text/html');

    const facts = {};
    doc.querySelectorAll('.User .About tr').forEach((tr) => {
      const label = tr.querySelector('th')?.textContent.trim();
      const value = tr.querySelector('td');
      if (!label || !value || label in facts) return;
      const tokens = [...value.querySelectorAll('.tokenText')].map((t) => t.textContent.trim());
      facts[label] = tokens.length ? tokens.join(', ') : value.textContent.trim();
    });
    // A count can be written in shorthand on the page, such as 6.9K for 6,900.
    const count = (cls) => {
      const text = String(doc.querySelector(`.BoxProfileFilter .${cls} .Count, .BoxProfileFilter a[href*="/profile/${cls.toLowerCase()}/"] .Count`)?.textContent || '0').trim();
      const match = text.replace(/,/g, '').match(/([\d.]+)\s*([KMB])?/i);
      if (!match) return 0;
      const scale = { K: 1e3, M: 1e6, B: 1e9 }[String(match[2] || '').toUpperCase()] || 1;
      return Math.round(Number(match[1]) * scale);
    };
    const shown = doc.querySelector('.User h1')?.textContent.trim() || name;
    // The profile page carries no id for the member itself, only cards for other members,
    // and the forum ignores a name in the thread filter. So a name lookup has no id.
    // The count of threads and comments is still read from the page.
    const userId = 0;

    return {
      site: site.name,
      id: userId,
      name: shown,
      url: `${site.base}/profile/${encodeURIComponent(name)}`,
      joined: facts.Joined || '',
      lastActive: facts['Last Active'] || '',
      threads: count('Discussions'),
      comments: count('Comments'),
      roles: facts.Roles || '',
      thanked: facts.Thanked || '',
      banned: false,
      note: userId ? '' : 'Found by name. The forum gives no member id for a name, so user_threads and user_comments need the id from elsewhere.',
    };
  },

  /** A member's threads, newest first. */
  async user_threads(args) {
    const site = siteOf(args);
    const id = idOf(args?.userId ?? args?.id);
    if (!id) throw new Error('user_threads needs a user id.');
    return {
      site: site.name,
      userId: id,
      threads: await Promise.all(records(await api(`/api/v2/discussions?insertUserID=${id}&limit=${Math.min(100, idOf(args?.limit) || 30)}`)).map((item) => wholeThread(site, item))),
    };
  },

  /** A member's comments, newest first. */
  async user_comments(args) {
    const site = siteOf(args);
    const id = idOf(args?.userId ?? args?.id);
    if (!id) throw new Error('user_comments needs a user id.');
    return {
      site: site.name,
      userId: id,
      comments: records(await api(`/api/v2/comments?insertUserID=${id}&limit=${Math.min(100, idOf(args?.limit) || 30)}`)).map((c) => {
        const text = htmlToText(c.body);
        return {
          id: c.commentID,
          url: `${site.base}/discussion/comment/${c.commentID}#Comment_${c.commentID}`,
          author: c.insertUser?.name || '',
          at: c.dateInserted || '',
          post: text,
          tokens: tokensOf(text),
        };
      }),
    };
  },

  /** Any other read of the API. One path, returned whole. */
  async forum_api(args) {
    const path = String(args?.path || '').trim();
    if (!path.startsWith('/api/v2/')) throw new Error('forum_api takes a path that starts with /api/v2/.');
    if (!/^\/api\/v2\/[A-Za-z0-9\-._~/?=&%+,]*$/.test(path)) throw new Error('That path has characters this tool does not allow.');
    if (/^\/api\/v2\/(authenticate|tokens|sessions|users\/\d+\/(password|email))/i.test(path)) {
      throw new Error('That path is not a read.');
    }
    return { path, data: await api(path) };
  },
};

export const TOOL_NAMES = Object.keys(tools);

export async function runTool(name, args) {
  const tool = tools[name];
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool(args || {});
}
