// Reads LowEndTalk and LowEndSpirit pages. Both run Vanilla, so the markup inside
// the frame is the same. Every selector here comes from docs/SITE-MAP.md.

const text = (node) => (node?.textContent || '').replace(/\s+/g, ' ').trim();

const number = (value) => {
  const source = String(value ?? '').replace(/,/g, '');
  const match = source.match(/(\d+(?:\.\d+)?)\s*([KMB])?/i);
  if (!match) return null;
  const unit = (match[2] || '').toUpperCase();
  const scale = unit === 'K' ? 1e3 : unit === 'M' ? 1e6 : unit === 'B' ? 1e9 : 1;
  return Math.round(Number(match[1]) * scale);
};

/** The title attribute holds the exact count; the text is rounded ("15.9K"). */
const count = (scope, selector) => {
  const node = scope?.querySelector(selector);
  return number(node?.getAttribute('title') || text(node));
};

const absolute = (href, base) => {
  try {
    return new URL(href, base).href;
  } catch {
    return '';
  }
};

export function parseList(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const threads = [];

  for (const row of doc.querySelectorAll('li.ItemDiscussion')) {
    const titleLink = row.querySelector('.Title a') || row.querySelector('a.Title');
    if (!titleLink) continue;
    const id = number(row.id) || number((titleLink.getAttribute('href') || '').match(/discussion\/(\d+)/)?.[1]);
    threads.push({
      id,
      title: text(titleLink),
      url: absolute(titleLink.getAttribute('href'), base),
      author: text(row.querySelector('.DiscussionAuthor')),
      category: text(row.querySelector('.MItem.Category')).replace(/^in\s+/i, ''),
      replies: count(row, '.CommentCount'),
      views: count(row, '.ViewCount'),
      lastBy: text(row.querySelector('.LastCommentBy')).replace(/^most recent by\s+/i, ''),
      startedAt: row.querySelector('.MItem.DateCreated time')?.getAttribute('datetime') || text(row.querySelector('.MItem.DateCreated')),
      lastAt: row.querySelector('.LastCommentDate time')?.getAttribute('datetime') || text(row.querySelector('.LastCommentDate')),
      newReplies: count(row, '.HasNew.NewCommentCount'),
      pinned: row.classList.contains('Announcement'),
    });
  }

  const next = [...doc.querySelectorAll('.Pager a, a[rel="next"]')]
    .find((link) => /next/i.test(text(link)) || link.getAttribute('rel') === 'next');
  const nextPage = Number((next?.getAttribute('href') || '').match(/\/p(\d+)/)?.[1]) || null;

  return {
    threads: threads.filter((thread) => thread.title),
    next: next ? absolute(next.getAttribute('href'), base) : null,
    nextPage,
  };
}

export function parseSearch(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const results = [];

  let rows = [...doc.querySelectorAll('li.Item-Search, li.Item.Item-Search')];
  if (!rows.length) rows = [...doc.querySelectorAll('.SearchResults li, .DataList li.Item')];

  for (const row of rows) {
    const link = row.querySelector('h3 a') || row.querySelector('a');
    if (!link) continue;
    const summary = text(row.querySelector('.Summary, .Excerpt')) || text(row).slice(0, 320);
    results.push({
      title: text(link),
      url: absolute(link.getAttribute('href'), base),
      author: text(row.querySelector('.MItem-Author') || row.querySelector('.Author')),
      date: text(row.querySelector('.MItem-DateInserted')) || row.querySelector('time')?.getAttribute('datetime') || '',
      summary: summary.slice(0, 320),
    });
  }

  return { results, url: base };
}

const cleanBody = (root) => {
  if (!root) return { body: '', links: [], images: [] };
  const clone = root.cloneNode(true);
  const images = [...clone.querySelectorAll('img[src]')]
    .map((img) => absolute(img.getAttribute('src'), 'https://lowendtalk.com'))
    .filter((href) => href.startsWith('https://'))
    .slice(0, 12);
  clone.querySelectorAll('blockquote, .Quote, .Spoiler, .Signature, .ThankedByBox, img, figcaption').forEach((node) => node.remove());
  const links = [...clone.querySelectorAll('a[href]')]
    .map((link) => absolute(link.getAttribute('href'), 'https://lowendtalk.com'))
    .filter((href) => href.startsWith('https://') && !/lowendtalk\.com\/(profile|discussion|messages)/.test(href))
    .slice(0, 6);
  const body = text(clone);
  return { body, links, images };
};

export function parseThread(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const op = doc.querySelector('.MessageList.Discussion .ItemDiscussion') || doc.querySelector('.ItemDiscussion');
  const title = text(doc.querySelector('#Item_0 h1')) || text(doc.querySelector('h1')) || text(op?.querySelector('.Title'));
  const category = text(op?.querySelector('.Category'));
  const posts = [];

  const addPost = (node, first = false) => {
    if (!node) return;
    const body = node.querySelector('.Message.userContent') || node.querySelector('.Message');
    const cleaned = cleanBody(body);
    posts.push({
      author: text(node.querySelector('.Author')) || text(node.querySelector('.Username')),
      role: [...(node.classList || [])].find((name) => name.startsWith('Role_'))?.slice(5) || '',
      at: node.querySelector('time')?.getAttribute('datetime') || text(node.querySelector('.DateCreated')),
      op: first,
      thanks: doc ? node.querySelectorAll('.ThankedByBox a').length : 0,
      body: first ? cleaned.body : cleaned.body.slice(0, 1600),
      links: cleaned.links,
      images: cleaned.images,
    });
  };

  addPost(op, true);
  for (const comment of [...doc.querySelectorAll('.CommentsWrap li.ItemComment')].slice(0, 20)) addPost(comment);

  const next = [...doc.querySelectorAll('.Pager a, a[rel="next"]')]
    .find((link) => /next/i.test(text(link)) || link.getAttribute('rel') === 'next');
  const nextPage = Number((next?.getAttribute('href') || '').match(/\/p(\d+)/)?.[1]) || null;

  return {
    title,
    category,
    url: base,
    replies: number(text(doc.querySelector('.CommentCount'))) ?? posts.length - 1,
    views: number(text(doc.querySelector('.ViewCount'))),
    posts,
    next: next ? absolute(next.getAttribute('href'), base) : null,
    nextPage,
  };
}

export function parseProfile(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const name = text(doc.querySelector('.Profile h1, h1.Name, .ProfileName, h1'));
  const facts = [];
  const labels = /^(Joined|Posts|Comments|Thanks|Location|Provider|Website|Following|Followers|Discussions|Reactions)/i;
  for (const item of doc.querySelectorAll('.DataList .Item, .ProfileInfo .Item, .Meta .Item')) {
    const line = text(item);
    if (line && labels.test(line)) facts.push(line.slice(0, 120));
  }
  const threads = [...doc.querySelectorAll('li.ItemDiscussion .Title a')]
    .slice(0, 8)
    .map((link) => ({ title: text(link), url: absolute(link.getAttribute('href'), base) }));
  return { name, facts, threads };
}

export function parseCategories(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('li.Item.Depth1, li.Item.Depth2')].map((row) => ({
    name: text(row.querySelector('.Title')),
    url: absolute(row.querySelector('.Title a')?.getAttribute('href'), base),
    threads: number(text(row.querySelector('.CountDiscussions'))),
    child: row.classList.contains('Depth2'),
  })).filter((row) => row.name);
}
