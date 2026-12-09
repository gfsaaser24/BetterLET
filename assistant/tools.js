// The toolkit reads the forum page that is already open in this window.
// No network, no search, no new tab. One tool: read_page.
import { parseList, parseThread } from './parse.js';

const SITES = {
  let: { base: 'https://lowendtalk.com', name: 'LowEndTalk' },
  les: { base: 'https://lowendspirit.com', name: 'LowEndSpirit' },
};

const siteOf = (url) => (/lowendspirit\.com/.test(url) ? SITES.les : SITES.let);

const kindOf = (url) => {
  if (/\/discussion\/\d+/.test(url)) return 'thread';
  if (/\/categories|\/discussions|\/p\d+/.test(url)) return 'list';
  return 'other';
};

const compactThread = (thread) => ({
  id: thread.id,
  title: thread.title,
  author: thread.author,
  replies: thread.replies,
  started: thread.startedAt || '',
  lastAt: thread.lastAt,
  url: thread.url,
});

// Kept so the settings panel still loads. Nothing is paced now: nothing is requested.
export const setGap = () => {};

const tools = {
  async read_page() {
    const opened = await chrome.runtime.sendMessage({ type: 'bl-open-page' });
    if (!opened) throw new Error('The assistant worker did not answer.');
    if (opened.error) throw new Error(opened.error);

    const site = siteOf(opened.url);
    const kind = kindOf(opened.url);

    if (kind === 'thread') {
      const thread = parseThread(opened.html, opened.url);
      const first = thread.posts[0] || {};
      return {
        site: site.name,
        kind: 'thread',
        url: opened.url,
        title: thread.title,
        author: first.author || '',
        started: first.at || '',
        replies: thread.replies,
        post: {
          author: first.author || '',
          at: first.at || '',
          body: first.body || '',
          images: first.images || [],
        },
        comments: thread.posts.slice(1, 12).map((post) => ({
          author: post.author,
          at: post.at,
          body: post.body,
        })),
      };
    }

    if (kind === 'list') {
      const list = parseList(opened.html, opened.url);
      return {
        site: site.name,
        kind: 'list',
        url: opened.url,
        threads: list.threads.slice(0, 40).map(compactThread),
        nextPage: list.nextPage,
        note: 'A listing holds titles only. There are no post bodies on this page.',
      };
    }

    return {
      site: site.name,
      kind: 'other',
      url: opened.url,
      note: 'This tab is not a discussion list and not a thread.',
    };
  },
};

export const TOOL_NAMES = Object.keys(tools);

export async function runTool(name, args) {
  const tool = tools[name];
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool(args || {});
}
