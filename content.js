// ==UserScript==
// @name         BetterLET
// @namespace    better-let
// @version      1.32
// @description  A cleaner LowEndTalk and LowEndSpirit: wide layout, compact rows, sorting, hide what you've seen.
// @match        https://lowendtalk.com/*
// @match        https://lowendspirit.com/*
// @grant        none
// ==/UserScript==

(() => {
  if (window.__letBetter) return;
  window.__letBetter = true;
  // Reveals the page once this script is done, even if it stops early or fails.
  queueMicrotask(() => document.documentElement.classList.add('bl-ready'));

  // ---- shared: date formatting + thread start-date cache ----
  const full = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const ago = (ms) => {
    if (!ms) return '?';
    const s = (Date.now() - ms) / 1000;
    return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago`
      : s < 86400 ? `${Math.round(s / 3600)}h ago`
      : s < 86400 * 60 ? `${Math.round(s / 86400)}d ago`
      : s < 86400 * 730 ? `${Math.round(s / 86400 / 30)}mo ago`
      : `${Math.round(s / 86400 / 365)}y ago`;
  };
  const fmt = (ms) => (ms ? `${full(ms)} (${ago(ms)})` : '?');
  const stamp = (ms) => {
    const d = new Date(ms);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  const DKEY = 'letBetter.started';
  const started = (() => { try { return JSON.parse(localStorage.getItem(DKEY)) || {}; } catch { return {}; } })();
  const saveStarted = () => { try { localStorage.setItem(DKEY, JSON.stringify(started)); } catch {} };
  const firstPostTime = (doc) => Date.parse(doc.querySelector('.DateCreated time')?.getAttribute('datetime') || '') || 0;

  // ---- polite page reads ----
  // When the site says slow down (429 or 503, or LowEndSpirit bouncing a request to /categories),
  // every background read stops for 10 minutes. popovers.js reads the same key.
  const BACKOFF_KEY = 'letBetter.backoff';
  const backingOff = () => { try { return Date.now() < +(localStorage.getItem(BACKOFF_KEY) || 0); } catch { return false; } };
  // anon: read the page signed out. A signed-in read of a thread counts as a view, and the forum then marks the
  // thread read. Background reads of threads must never do that.
  const politeFetch = async (url, { background = true, anon = false } = {}) => {
    if (background && backingOff()) throw new Error('BetterLET: waiting, the site asked to slow down');
    const res = await fetch(url, { credentials: anon ? 'omit' : 'include' });
    const asked = new URL(url, location.href).pathname;
    const bounced = res.redirected && new URL(res.url).pathname === '/categories' && asked !== '/categories';
    if (res.status === 429 || res.status === 503 || bounced) {
      try { localStorage.setItem(BACKOFF_KEY, String(Date.now() + 10 * 60 * 1000)); } catch {}
      throw new Error('BetterLET: the site asked to slow down');
    }
    return res;
  };

  // OG keeps the stock page: no rail, no rebuilt pages, only the small features.
  const og = document.documentElement.classList.contains('bl-og');

  // ---- two forums: the inside markup is the same, the page frame is not ----
  // LowEndTalk: #Head, #Body > .Row (#Panel), #Foot. LowEndSpirit: #MainHeader, main.MainContent and aside.Panel in a .Frame-row, .Frame-footer.
  const les = document.documentElement.classList.contains('bl-site-les');
  const siteName = les ? 'LowEndSpirit' : 'LowEndTalk';
  const mainColumn = les ? document.querySelector('main.MainContent') : document.querySelector('.ContentColumn');
  // The shared styles target .ContentColumn, so LowEndSpirit's main column gets that class too.
  if (les && mainColumn && !og) mainColumn.classList.add('ContentColumn');
  const frame = les
    ? { row: mainColumn?.closest('.Frame-row'), panel: document.querySelector('aside.Panel'), foot: document.querySelector('.Frame-footer'), head: document.querySelector('#MainHeader .Header-right') }
    : { row: document.querySelector('#Body > .Row'), panel: document.querySelector('#Panel'), foot: document.querySelector('#Foot'), head: document.querySelector('#Head .Row') };
  if (les && !og) {
    frame.row?.classList.add('bl-les-row');
    frame.panel?.classList.add('bl-les-panel');
  }

  // The right column closes when nothing in it shows, such as when an ad blocker hides or strips
  // the ad blocks, so nobody gets an empty column.
  const fitPanel = () => {
    const box = frame.row;
    const side = frame.panel;
    if (!box || !side || og) return;
    const shows = (el) => {
      if (['SCRIPT', 'STYLE', 'BR'].includes(el.tagName) || getComputedStyle(el).display === 'none') return false;
      const media = [...el.querySelectorAll('img, iframe')];
      return Boolean(el.textContent.trim()) || media.some((m) => m.tagName === 'IFRAME' || !m.complete || m.naturalWidth > 0);
    };
    box.classList.toggle('bl-no-panel', ![...side.children].some(shows));
  };

  // ---- left rail: move the useful sidebar blocks away from the ads ----
  const { row, panel } = frame;
  if (row && panel && !og) {
    const rail = document.createElement('div');
    rail.id = 'bl-rail';
    const scroll = document.createElement('div');
    scroll.id = 'bl-rail-scroll';
    // MeBox sits outside the scroll area, or its flyouts get clipped.
    const me = panel.querySelector(':scope > .MeBox');
    if (me) rail.appendChild(me);
    rail.appendChild(scroll);
    ['.GuestBox', '.BoxNewDiscussion', 'a.NewConversation', 'a.Button.Danger', '.UserBox', '.BoxProfileFilter', '.SideMenu',
      '.BoxDiscussionFilter', '.BoxCategories', '.BoxInThisDiscussion', '.InThisConversation', '.AddPeople']
      .forEach((sel) => panel.querySelectorAll(`:scope > ${sel}`).forEach((el) => scroll.appendChild(el)));
    row.prepend(rail);
    fitPanel();
    addEventListener('load', fitPanel);
    // Sponsor blocks can fill in after load.
    setTimeout(fitPanel, 3000);

    const { foot } = frame;
    if (foot) {
      const fit = () => row.style.setProperty('--bl-foot-h', `${foot.offsetHeight + 24}px`);
      fit();
      new ResizeObserver(fit).observe(foot);
    }
  }

  // ---- left rail categories: LowEndSpirit's sidebar has none, so build one from /categories ----
  // Same classes as LowEndTalk's own categories box, so the rail styles apply. Cached for a day.
  const railScrollBox = document.getElementById('bl-rail-scroll');
  if (railScrollBox && !railScrollBox.querySelector('.BoxCategories')) {
    const CATS_KEY = 'letBetter.cats';
    const box = document.createElement('div');
    box.className = 'Box BoxCategories bl-built-cats';
    const head = document.createElement('h4');
    head.textContent = 'Categories';
    const ul = document.createElement('ul');
    ul.className = 'PanelInfo PanelCategories';
    box.append(head, ul);
    railScrollBox.appendChild(box);
    const here = location.pathname.match(/^\/categories\/([^/]+)/)?.[1] || '';
    const paintCats = (cats) => {
      ul.replaceChildren();
      cats.forEach((c) => {
        const li = document.createElement('li');
        li.className = `ClearFix Depth${c.depth}${c.slug === here ? ' Active' : ''}`;
        const a = document.createElement('a');
        a.className = 'ItemLink';
        a.href = `/categories/${c.slug}`;
        if (c.count) {
          const aside = document.createElement('span');
          aside.className = 'Aside';
          const count = document.createElement('span');
          count.className = 'Count';
          count.textContent = c.count;
          aside.appendChild(count);
          a.appendChild(aside);
        }
        a.append(c.name);
        li.appendChild(a);
        ul.appendChild(li);
      });
      if (!cats.length) box.remove();
    };
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(CATS_KEY)); } catch {}
    if (cached && Date.now() - cached.at < 86400000) paintCats(cached.cats);
    else {
      politeFetch('/categories').then((r) => r.text()).then((html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const cats = [...doc.querySelectorAll('ul.CategoryList > li[id^="Category_"]')].map((li) => {
          const link = li.querySelector('.TitleWrap a.Title, .TitleWrap a');
          const slug = (link?.getAttribute('href') || '').match(/\/categories\/([^/?#]+)/)?.[1];
          // The site's own stylesheet hides these two from members.
          if (!slug || /^(main-site-posts|help)$/i.test(slug)) return null;
          return { slug, name: link.textContent.trim(), depth: /\bDepth2\b/.test(li.className) ? 2 : 1, count: li.querySelector('.DiscussionCount .Number')?.textContent.trim() || '' };
        }).filter(Boolean);
        if (cats.length) try { localStorage.setItem(CATS_KEY, JSON.stringify({ at: Date.now(), cats })); } catch {}
        paintCats(cats);
      }).catch(() => box.remove());
    }
  }

  // ---- left rail lists: threads you started and threads you posted in, read from your profile ----
  // Signed in only. Cached for 5 minutes per forum, so page views do not refetch them.
  const meSlug = (() => {
    const skip = /^(edit|notifications|preferences|password|picture|signature|activity|comments|discussions|quotes|connections|invitations|tokens)$/i;
    for (const a of document.querySelectorAll('.MeBox a[href*="/profile/"]')) {
      const m = new URL(a.href, location.href).pathname.match(/^\/profile\/([^/]+)$/);
      if (m && !skip.test(m[1])) return m[1];
    }
    return '';
  })();
  const railScroll = document.getElementById('bl-rail-scroll');
  const signedInRail = document.querySelector('.MeBox .Username, .MeBox a[href^="/profile/"], .MeBox a[href*="/profile/"]');
  if (railScroll && signedInRail) {
    const RAIL_KEY = 'letBetter.rail';
    const RAIL_TTL = 5 * 60 * 1000;
    const mk = (tag, cls, text) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const section = (title, all) => {
      const box = mk('section', 'bl-rail-list');
      const head = mk('h4');
      const link = mk('a', '', title);
      link.href = all;
      head.appendChild(link);
      const ul = mk('ul');
      ul.appendChild(mk('li', 'bl-rail-empty', 'Loading…'));
      box.append(head, ul);
      railScroll.appendChild(box);
      return ul;
    };
    // Without a name these pages show the signed-in member. The name from the header is only a fallback.
    const mineUl = section('My threads', '/profile/discussions');
    const postedUl = section('Posted in', '/profile/comments');
    const paint = (ul, items, empty) => {
      ul.replaceChildren();
      if (!items.length) ul.appendChild(mk('li', 'bl-rail-empty', empty));
      items.slice(0, 8).forEach((t) => {
        const li = mk('li', t.fresh ? 'bl-rail-new' : '');
        const a = mk('a', 'bl-rail-t', t.title);
        a.href = t.href;
        if (t.tip) a.title = t.tip;
        li.appendChild(a);
        const meta = [t.fresh, t.n !== undefined ? `${t.n} replies` : '', t.ms ? ago(t.ms) : ''].filter(Boolean).join(' · ');
        if (meta) li.appendChild(mk('span', 'bl-rail-meta', meta));
        ul.appendChild(li);
      });
    };
    const pageOf = (url) => politeFetch(url).then((r) => {
      if (!r.ok || r.url.includes('/entry/signin')) throw new Error(String(r.status));
      return r.text();
    }).then((html) => new DOMParser().parseFromString(html, 'text/html'));
    const ownPage = (kind) => pageOf(`/profile/${kind}`).catch((err) => {
      if (!meSlug) throw err;
      return pageOf(`/profile/${kind}/${meSlug}`);
    });
    const readMine = (doc) => [...doc.querySelectorAll('li.ItemDiscussion')].map((li) => {
      const a = li.querySelector('.Title a');
      return a && {
        title: a.textContent.trim(),
        href: (a.getAttribute('href') || '').replace(/(\/p\d+)?(#.*)?$/, '/p1'),
        n: (li.querySelector('.CommentCount .Number')?.textContent || '0').trim(),
        fresh: li.querySelector('.HasNew')?.textContent.trim() || '',
        ms: Date.parse(li.querySelector('.LastCommentDate time')?.getAttribute('datetime') || '') || 0,
      };
    }).filter(Boolean);
    // The comments page lists each comment with its thread. One row per thread, newest first.
    const readPosted = (doc) => {
      const seen = new Set();
      return [...doc.querySelectorAll('.DataList li[id^="Comment_"]')].map((li) => {
        const a = li.querySelector('.Meta b a, .Meta a[href*="/discussion/comment/"]');
        const title = a?.textContent.trim();
        if (!title || seen.has(title)) return null;
        seen.add(title);
        return { title, href: a.getAttribute('href'), tip: 'Go to your latest comment in this thread', ms: Date.parse(li.querySelector('time')?.getAttribute('datetime') || '') || 0 };
      }).filter(Boolean);
    };
    let cache = null;
    try { cache = JSON.parse(localStorage.getItem(RAIL_KEY)); } catch {}
    if (cache && cache.slug === (meSlug || 'me') && Date.now() - cache.at < RAIL_TTL) {
      paint(mineUl, cache.mine, 'No threads yet.');
      paint(postedUl, cache.posted, 'No comments yet.');
    } else {
      (async () => {
        const fresh = { slug: meSlug || 'me', at: Date.now(), mine: [], posted: [] };
        try { fresh.mine = readMine(await ownPage('discussions')); paint(mineUl, fresh.mine, 'No threads yet.'); }
        catch { paint(mineUl, [], 'Could not load this list.'); fresh.at = 0; }
        try { fresh.posted = readPosted(await ownPage('comments')); paint(postedUl, fresh.posted, 'No comments yet.'); }
        catch { paint(postedUl, [], 'Could not load this list.'); fresh.at = 0; }
        try { localStorage.setItem(RAIL_KEY, JSON.stringify(fresh)); } catch {}
      })();
    }
  }

  // ---- settings: one gear beside the search box, with design and theme inside ----
  const headRow = frame.head;
  if (headRow && window.__letBetterTheme) {
    const theme = window.__letBetterTheme;
    const box = document.createElement('div');
    box.id = 'bl-settings';
    const option = (key, value, label) => `<button type="button" role="menuitemradio" data-${key}="${value}">${label}</button>`;
    box.innerHTML = `
      <button type="button" class="bl-gear" title="BetterLET settings" aria-label="BetterLET settings" aria-haspopup="menu" aria-expanded="false"><span class="bl-gear-icon" aria-hidden="true"></span></button>
      <div class="bl-menu" role="menu" hidden>
        <div class="bl-menu-label">Design</div>
        ${option('design', 'og', 'OG')}${option('design', 'v1', 'V1')}${option('design', 'v2', 'V2')}
        <div class="bl-menu-label">Theme</div>
        ${option('mode', 'auto', 'Auto')}${option('mode', 'light', 'Light')}${option('mode', 'dark', 'Dark')}
        <div class="bl-menu-label">Signatures</div>
        ${option('sig', 'expanded', 'Expanded')}${option('sig', 'collapsed', 'Collapsed')}
        ${les ? `<div class="bl-menu-label">Karma flair</div>${option('flair', 'on', 'On')}${option('flair', 'bad', 'Bad karma only')}${option('flair', 'off', 'Off')}` : ''}
        <div class="bl-menu-label">People</div>
        <button type="button" role="menuitem" data-link="blocked">Blocked people</button>
        <div class="bl-menu-label">BetterLET ${globalThis.chrome?.runtime?.getManifest?.().version || ''}</div>
        <button type="button" role="menuitem" class="bl-updates" data-link="update">Updates and changelog</button>
      </div>`;
    const gear = box.querySelector('.bl-gear');
    const menu = box.querySelector('.bl-menu');
    const mark = () => menu.querySelectorAll('button').forEach((b) => {
      const { design, mode, sig, flair } = b.dataset;
      const on = design ? design === theme.getDesign() : mode ? mode === theme.get() : flair ? flair === theme.getFlair?.() : sig === theme.getSignatures();
      b.setAttribute('aria-checked', String(on));
    });
    const toggle = (open) => {
      menu.hidden = !open;
      gear.setAttribute('aria-expanded', String(open));
    };
    gear.addEventListener('click', () => toggle(menu.hidden));
    menu.addEventListener('click', (e) => {
      const { design, mode, sig, flair } = e.target.dataset;
      if (design) theme.setDesign(design);
      if (mode) theme.set(mode);
      if (sig) theme.setSignatures(sig);
      if (flair) theme.setFlair(flair);
      if (e.target.dataset.link === 'update') chrome.runtime.sendMessage({ type: 'bl-open-update' });
      if (e.target.dataset.link === 'blocked') { toggle(false); window.__letBetterBlock?.manage(); }
      mark();
    });
    document.addEventListener('click', (e) => { if (!box.contains(e.target)) toggle(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
    mark();
    // The search box floats right on the stock page, so a float placed after it lands to its left.
    if (les) headRow.prepend(box);
    else if (og) headRow.querySelector('.SiteSearch')?.after(box);
    else headRow.appendChild(box);
  }

  // ---- update alert: the background script saves the latest release, this shows it ----
  if (globalThis.chrome?.storage?.local) {
    const installed = chrome.runtime.getManifest().version;
    const isNewer = (version) => String(version).localeCompare(installed, undefined, { numeric: true }) > 0;
    const showUpdate = ({ latest, dismissed }) => {
      document.getElementById('bl-update')?.remove();
      if (!latest || !isNewer(latest.version) || dismissed === latest.version) return;
      const bar = document.createElement('div');
      bar.id = 'bl-update';
      bar.setAttribute('role', 'status');
      const text = document.createElement('span');
      text.textContent = `BetterLET ${latest.version} is ready.`;
      const open = document.createElement('button');
      open.type = 'button';
      open.textContent = 'Update now';
      open.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'bl-open-update' }));
      const later = document.createElement('button');
      later.type = 'button';
      later.className = 'bl-update-later';
      later.textContent = 'Later';
      later.addEventListener('click', () => chrome.storage.local.set({ dismissed: latest.version }));
      bar.append(text, open, later);
      mainColumn?.prepend(bar);
    };
    const paintUpdate = () => chrome.storage.local.get(['latest', 'dismissed']).then(showUpdate).catch(() => {});
    paintUpdate();
    chrome.storage.onChanged.addListener(paintUpdate);
  }

  // ---- clicks that work on every page ----
  document.addEventListener('click', (e) => {
    // Runs in capture, before the site's own handler.
    if (e.target.closest?.('a[href*="/discussions/markallviewed"]') && !confirm('Mark ALL threads as viewed? You cannot undo this.')) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);

  // Links to other sites open in a new tab. Set at click time, so it also covers links added later.
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[href]');
    if (!link || !/^https?:$/.test(link.protocol) || link.hostname === location.hostname) return;
    link.target = '_blank';
    link.relList.add('noopener');
  }, true);

  // The site's autosize measures the box while Preview hides it, so Edit brings it back far too tall.
  // A focus event makes it measure again, without moving the cursor.
  document.addEventListener('click', (e) => {
    const box = e.target.closest?.('a.WriteButton')?.closest('form')?.querySelector('textarea');
    if (!box) return;
    setTimeout(() => ['focus', 'keyup'].forEach((type) => box.dispatchEvent(new Event(type))), 50);
  });

  // Ctrl+Shift+M hides or shows the ads. It has no menu item on purpose.
  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || !e.shiftKey || e.altKey || e.code !== 'KeyM' || e.repeat || !window.__letBetterTheme?.toggleAds) return;
    e.preventDefault();
    const hidden = window.__letBetterTheme.toggleAds();
    fitPanel();
    document.getElementById('bl-toast')?.remove();
    const toast = document.createElement('div');
    toast.id = 'bl-toast';
    toast.setAttribute('role', 'status');
    toast.textContent = hidden ? 'Ads hidden' : 'Ads shown';
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 1600);
  }, true);

  // Ctrl+Enter (Cmd+Enter on Mac) sends a comment or message reply. Event delegation also covers inline edit boxes.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.repeat || e.isComposing) return;
    const box = e.target.closest?.('textarea');
    if (!box?.value.trim()) return;
    const send = box.closest('form')?.querySelector('input.CommentButton, input#Form_SendMessage');
    if (!send || send.disabled) return;
    e.preventDefault();
    send.click();
  });

  document.addEventListener('click', (e) => {
    const thanked = e.target.closest?.('.ThankedBy');
    if (thanked) thanked.closest('.ThankedByBox')?.classList.toggle('bl-open');
    const sig = e.target.closest?.('.bl-sig-toggle');
    if (sig) {
      const open = sig.closest('.ItemComment, .ItemDiscussion').classList.toggle('bl-sig-open');
      sig.textContent = open ? 'Hide signature' : 'Show signature';
    }
  });

  // ---- saved state ----
  const KEY = 'letBetter.v1';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const saveState = (data) => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {} };
  // Two "opened" maps join by the newest time per thread. A tab left open must never write back an older time.
  const mergeOpened = (a = {}, b = {}) => {
    const out = { ...a };
    for (const [id, t] of Object.entries(b)) if (!(out[id] >= t)) out[id] = t;
    return out;
  };

  // ---- thread page: show started + last comment, collapse signatures ----
  const threadId = +(location.pathname.match(/^\/discussion\/(\d+)/) || [])[1];
  if (threadId) {
    // Any way of reaching a thread counts as opening it.
    const onPage1 = !/\/p\d+/.test(location.pathname) || /\/p1$/.test(location.pathname);
    const allTimes = [...document.querySelectorAll('time[datetime]')].map((t) => Date.parse(t.getAttribute('datetime')) || 0);
    const last = Math.max(0, ...allTimes);
    // The newest comment on this page counts too, so a computer clock behind the forum's clock
    // does not leave a thread you just read looking unread.
    const saved = load();
    saveState({ ...saved, opened: mergeOpened(saved.opened, { [threadId]: Math.max(Date.now(), last) }) });
    const box = document.createElement('div');
    box.id = 'lb-thread-dates';
    const paint = () => { box.innerHTML = `<b>Started:</b> ${fmt(started[threadId])} &nbsp;·&nbsp; <b>Last comment:</b> ${fmt(last)}`; };
    if (onPage1 && firstPostTime(document)) { started[threadId] = firstPostTime(document); saveStarted(); }
    paint();
    const anchor = document.querySelector('.MessageList, .DataList.Comments, #Content h1');
    anchor?.parentNode.insertBefore(box, anchor);
    if (!started[threadId]) {
      politeFetch(`/discussion/${threadId}`).then((r) => r.text()).then((html) => {
        const t = firstPostTime(new DOMParser().parseFromString(html, 'text/html'));
        if (t) { started[threadId] = t; saveStarted(); paint(); }
      }).catch(() => {});
    }
    // Land on the whole last comment card, clear of the sticky header (scroll-margin in styles.css).
    if (location.hash === '#latest') {
      const cards = document.querySelectorAll('li.ItemComment');
      const card = cards[cards.length - 1];
      if (card) {
        let held = true;
        const jump = () => { if (held) card.scrollIntoView({ block: 'start' }); };
        ['wheel', 'keydown', 'pointerdown', 'touchstart'].forEach((type) => addEventListener(type, () => { held = false; }, { once: true, passive: true }));
        // Run again after load: images above the card push it down, and the site scrolls too.
        requestAnimationFrame(jump);
        if (document.readyState === 'complete') setTimeout(jump, 120);
        else addEventListener('load', () => setTimeout(jump, 120), { once: true });
      }
    }
    // The site puts Thanks in the small date line. Move it beside Quote. Moving keeps the site's click handler.
    document.querySelectorAll('.ItemComment, .ItemDiscussion').forEach((item) => {
      const thank = item.querySelector('span.Thank, span.UnThank');
      const row = item.querySelector('.Reactions');
      if (thank && row) row.append(thank);
    });
    document.querySelectorAll('.Signature').forEach((sig) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bl-sig-toggle';
      btn.textContent = 'Show signature';
      sig.before(btn);
    });
  }

  // ---- profile page: one header card with a spec plate ----
  const user = document.querySelector('.Profile .User');
  if (document.body.classList.contains('Profile') && user && !og) {
    const card = document.createElement('div');
    card.id = 'bl-profile-head';
    const photo = document.querySelector('.PhotoWrapLarge');
    if (photo) card.appendChild(photo);
    const name = user.querySelector('h1');
    if (name) card.appendChild(name);
    const options = document.querySelector('.ProfileOptions');
    if (options) card.appendChild(options);
    user.prepend(card);
    // The site's facts used to be a dl.About list. Now they are a table in div.About (th = label, td = value).
    // Build the old list from the table, so the spec plate works on both.
    let dl = user.querySelector('dl.About');
    const rows = dl ? [] : [...user.querySelectorAll(':scope > .About tr')];
    if (rows.length) {
      dl = document.createElement('dl');
      dl.className = 'About';
      rows.forEach((tr) => {
        const label = tr.querySelector('th')?.textContent.trim();
        const value = tr.querySelector('td');
        if (!label || !value) return;
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        // Roles come as separate tokens, so join them with commas.
        const tokens = [...value.querySelectorAll('.tokenText')].map((t) => t.textContent.trim());
        dd.textContent = tokens.length ? tokens.join(', ') : value.textContent.trim();
        dl.append(dt, dd);
      });
    }
    if (dl) {
      [...dl.querySelectorAll(':scope > dt')].forEach((dt) => {
        const pair = document.createElement('div');
        pair.className = `bl-spec ${dt.className}`;
        const dd = dt.nextElementSibling;
        dt.before(pair);
        pair.appendChild(dt);
        if (dd?.tagName === 'DD') pair.appendChild(dd);
      });
      user.appendChild(dl);
    }
    // No warnings is one fact on the plate, not a section.
    const warnings = document.querySelector('.Warnings');
    if (warnings?.querySelector('.NoWarning') && dl) {
      const pair = document.createElement('div');
      pair.className = 'bl-spec';
      pair.innerHTML = '<dt>Warnings</dt><dd>None</dd>';
      dl.appendChild(pair);
      warnings.classList.add('bl-quiet');
    }
  }

  // ---- categories page: same rack as the thread list ----
  const catRows = [...document.querySelectorAll('li[id^="Category_"]')];
  if (catRows.length && !og) {
    const rack = catRows[0].closest('ul');
    rack.classList.add('bl-rack', 'bl-cats');
    const head = document.createElement('div');
    head.id = 'bl-cat-head';
    head.innerHTML = '<span>Category</span><span>Threads</span><span>Replies</span><span>Latest</span>';
    rack.parentNode.insertBefore(head, rack);
    catRows.forEach((li) => {
      const content = li.querySelector('.ItemContent');
      const title = li.querySelector('.TitleWrap');
      const about = li.querySelector('.CategoryDescription');
      if (!content || !title) return;
      const led = document.createElement('span');
      led.className = 'bl-led';
      led.setAttribute('aria-hidden', 'true');
      content.prepend(led);
      const main = document.createElement('div');
      main.className = 'bl-main';
      title.before(main);
      main.appendChild(title);
      if (about) main.appendChild(about);
      const count = (cls, sel) => {
        const el = document.createElement('div');
        el.className = `bl-cell ${cls}`;
        const n = li.querySelector(`${sel} .Number`);
        el.innerHTML = '<b></b>';
        el.firstChild.textContent = n?.textContent.trim() || '0';
        if (n) el.title = n.title;
        return el;
      };
      const latest = document.createElement('div');
      latest.className = 'bl-latest';
      const post = li.querySelector('.LatestPostTitle');
      if (post) {
        latest.appendChild(post.cloneNode(true));
        const by = document.createElement('span');
        const who = li.querySelector('.MostRecentBy a');
        if (who) by.appendChild(who.cloneNode(true));
        const when = Date.parse(li.querySelector('.MostRecentOn time')?.getAttribute('datetime') || '') || 0;
        if (when) {
          by.append(` ${ago(when)}`);
          by.title = full(when);
        }
        latest.appendChild(by);
      }
      content.append(count('bl-threads', '.DiscussionCount'), count('bl-replies', '.CommentCount'), latest);
    });
  }

  // ---- dashboard: your numbers and threads on one page, at /discussions#dashboard ----
  const signedIn = document.querySelector('.MeBox .Username, .MeBox a[href^="/profile/"]');
  const discussionsLink = document.querySelector('#Head .SiteMenu a[href="/discussions"]');
  const lesNav = les && document.querySelector('#MainHeader .Header-desktopNav');
  if (signedIn && lesNav) {
    const item = document.createElement('div');
    item.className = 'Navigation-linkContainer';
    item.innerHTML = '<a href="/discussions#dashboard" class="Navigation-link">Dashboard</a>';
    lesNav.prepend(item);
  } else if (signedIn && discussionsLink) {
    const li = document.createElement('li');
    li.innerHTML = '<a href="/discussions#dashboard">Dashboard</a>';
    // The space matches the stock menu, where spaces set the gap between items.
    discussionsLink.closest('li').after(' ', li);
  }
  addEventListener('hashchange', () => { if (location.pathname === '/discussions') location.reload(); });
  const content = mainColumn;
  if (location.pathname === '/discussions' && location.hash === '#dashboard' && content) {
    document.documentElement.classList.add('bl-dash-on');
    document.title = `Dashboard — ${siteName}`;
    const dash = document.createElement('div');
    dash.id = 'bl-dash';
    content.prepend(dash);
    const el = (tag, cls, text) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    dash.appendChild(el('h1', '', 'Dashboard'));
    if (!signedIn) {
      dash.appendChild(el('p', 'bl-dash-empty', 'Sign in to see your dashboard.'));
      return;
    }
    const stats = el('div', 'bl-dash-stats');
    dash.appendChild(stats);
    const stat = (label, value, href) => {
      const card = el('a', 'bl-dash-stat');
      card.href = href;
      card.append(el('b', '', value), el('span', '', label));
      stats.appendChild(card);
      return card;
    };
    const countOf = (href) => document.querySelector(`a[href="${href}"] .Count, a[href="${href}"] .Aside`)?.textContent.trim() || '0';
    const profile = signedIn.getAttribute('href');
    const bell = [...document.querySelectorAll('.MeBox a')].find((link) => link.textContent.includes('Notifications'));
    stat('Notifications', bell?.querySelector('.Alert')?.textContent.trim() || '0', '/profile/notifications');
    stat('Bookmarks', countOf('/discussions/bookmarked'), '/discussions/bookmarked');
    stat('My threads', countOf('/discussions/mine'), '/discussions/mine');
    stat('Drafts', countOf('/drafts'), '/drafts');
    const thanks = stat('Thanks received', '…', '/profile');
    const pageOf = (url) => politeFetch(url).then((r) => r.text()).then((html) => new DOMParser().parseFromString(html, 'text/html'));
    if (profile) {
      pageOf(profile).then((doc) => {
        // Old profile pages: dd.ReceivedThankCount. New ones: the Thanked count in the profile menu.
        const count = doc.querySelector('dd.ReceivedThankCount')?.textContent.trim()
          || doc.querySelector('.BoxProfileFilter li.Thanked .Count')?.textContent.trim();
        thanks.firstChild.textContent = count || '0';
      }).catch(() => { thanks.firstChild.textContent = '?'; });
    }
    const threads = (title, url) => {
      const section = el('section', 'bl-dash-box');
      section.appendChild(el('h2', '', title));
      const rows = el('ul');
      section.appendChild(rows);
      dash.appendChild(section);
      pageOf(url).then((doc) => {
        const items = [...doc.querySelectorAll('li.ItemDiscussion')].map((li) => ({
          link: li.querySelector('.Title a'),
          fresh: li.querySelector('.HasNew')?.textContent.trim() || '',
          by: li.querySelector('.LastCommentBy a')?.textContent.trim() || '',
          ms: Date.parse(li.querySelector('.LastCommentDate time')?.getAttribute('datetime') || '') || 0,
        })).filter((t) => t.link);
        items.sort((a, b) => Boolean(b.fresh) - Boolean(a.fresh) || b.ms - a.ms);
        if (!items.length) section.appendChild(el('p', 'bl-dash-empty', 'Nothing here yet.'));
        items.slice(0, 10).forEach((t) => {
          const href = t.link.getAttribute('href') || '';
          const row = el('li', t.fresh ? 'bl-dash-new' : '');
          const name = el('a', 'bl-dash-title', t.link.textContent.trim());
          name.href = href.replace(/(\/p\d+)?(#.*)?$/, '/p1');
          row.appendChild(name);
          const meta = el('div', 'bl-dash-meta');
          if (t.fresh) meta.appendChild(el('span', 'bl-dash-badge', t.fresh));
          if (t.ms) {
            meta.append(t.by ? `Last comment by ${t.by} on ` : 'Last comment on ');
            const when = el('a', 'bl-when', stamp(t.ms));
            when.href = href.includes('#') ? href : `${href}#latest`;
            meta.appendChild(when);
          }
          row.appendChild(meta);
          rows.appendChild(row);
        });
      }).catch(() => section.appendChild(el('p', 'bl-dash-empty', 'Could not load this list.')));
    };
    threads('My threads', '/discussions/mine');
    threads('Bookmarks', '/discussions/bookmarked');
    return;
  }

  const list = document.querySelector('ul.Discussions');
  if (!list) return;
  if (!og) list.classList.add('bl-rack');

  const state = Object.assign({ sort: 'reply', show: 'all', hideSeen: false, hidePinned: false, seen: {}, opened: {} }, load());
  const save = () => {
    state.opened = mergeOpened(load().opened, state.opened);
    saveState(state);
  };

  const idOf = (li) => +(li.id.match(/\d+/) || [0])[0];
  const replyTime = (li) => Date.parse(li.querySelector('.LastCommentDate time')?.getAttribute('datetime') || '') || 0;
  const comments = (li) => {
    const t = (li.querySelector('.CommentCount .Number')?.textContent || '0').trim().toUpperCase();
    const n = parseFloat(t);
    return t.endsWith('K') ? Math.round(n * 1000) : n || 0;
  };
  const isPinned = (li) => li.classList.contains('Announcement');

  const isMine = (li) => li.classList.contains('Mine');

  // ---- deal and giveaway finder ----
  // Category first, then words in the title. Both forums' offer and giveaway categories are listed.
  const DEAL_CATS = /^(offers|shared-hosting-offers|must-see-deals-?|vps|dedicated-server|shared-hosting|services)$/;
  const GIFT_CATS = /^(giveaways-freebies|free-offers-and-stuff)$/;
  const NOT_DEALS = /^(requests|help|meta|outages|reviews|security|technical)$/;
  const GIFT_WORDS = /\bgive\s?-?aways?\b|\bgiving away\b|\braffles?\b|\bcontests?\b|\bfreebies?\b|\bfree (vps|server|credits?|hosting|months?)\b/i;
  const DEAL_WORDS = /[$€£]\s?\d|\d\s?(usd|eur|gbp)\b|\/\s?(mo|month|yr|year)\b|\d+\s?% ?off\b|\bsale\b|\bdiscounts?\b|black friday|cyber monday|\bcoupons?\b|\bpromo\b|\bdeals?\b/i;
  const catOf = (li) => (li.querySelector('.Meta-Discussion .Category, .MItem.Category')?.className.match(/\bCategory-([\w-]+)/) || [])[1]?.toLowerCase() || '';
  const kindOf = (li) => {
    if (li.dataset.blKind !== undefined) return li.dataset.blKind;
    const cat = catOf(li);
    const title = li.querySelector('.Title')?.textContent || '';
    const kind = GIFT_CATS.test(cat) || GIFT_WORDS.test(title) ? 'gift'
      : DEAL_CATS.test(cat) || (!NOT_DEALS.test(cat) && DEAL_WORDS.test(title)) ? 'deal' : '';
    li.dataset.blKind = kind;
    return kind;
  };
  const kindTag = (li) => {
    const kind = kindOf(li);
    if (!kind) return null;
    const tag = document.createElement('span');
    tag.className = `bl-kind bl-kind-${kind}`;
    tag.textContent = kind === 'gift' ? 'Giveaway' : 'Deal';
    return tag;
  };
  const shows = (li) => ({ deals: kindOf(li) === 'deal', gifts: kindOf(li) === 'gift', nodeals: kindOf(li) !== 'deal' }[state.show] ?? true);

  // Versions up to 1.33 read threads for their start dates while signed in, so the forum marked threads read that
  // nobody opened. Those threads (a start date on file, never opened here) do not trust the Read mark until a reply
  // newer than this update arrives.
  if (!state.readSince) {
    state.readSince = Date.now();
    state.fetchedBefore = Object.keys(started).filter((id) => !state.opened[id]).map(Number);
    save();
  }
  const fetchedEarlier = new Set(state.fetchedBefore || []);
  const fetchedBefore = (li) => fetchedEarlier.has(idOf(li)) && replyTime(li) < state.readSince;

  // Seen = you opened it (or marked it) and no new replies since, here or anywhere else. BetterLET's own record
  // lives in one browser, so the forum's "Read" mark counts too: it means you opened the thread on any device and
  // nothing is new. Only "Read" counts. "New" (never opened) and "Unread" (new replies) do not.
  const isSeen = (li) => {
    const id = idOf(li);
    if (li.classList.contains('Read') && !li.querySelector('.HasNew') && !fetchedBefore(li)) return true;
    if (state.opened[id] >= replyTime(li)) return true;
    const rec = state.seen[id];
    return rec !== undefined && comments(li) <= rec;
  };
  const markSeen = (li) => { state.opened[idOf(li)] = Date.now(); save(); };

  // Page loading state, shared by the button and the finder.
  const nextOf = (doc) => { const h = doc.querySelector('.Pager a.Next')?.getAttribute('href'); return h ? new URL(h, location.href).href : null; };
  let nextUrl = nextOf(document);
  let loading = false;
  let fills = 0;

  // ---- toolbar ----
  const bar = document.createElement('div');
  bar.id = 'let-better-bar';
  bar.innerHTML = `
    <label>Sort
      <select data-k="sort">
        <option value="reply">Newest reply</option>
        <option value="created">Newest thread</option>
        <option value="oldest">Oldest thread</option>
        <option value="comments">Most replies</option>
      </select>
    </label>
    <label>Show
      <select data-k="show">
        <option value="all">All</option>
        <option value="deals">Deals</option>
        <option value="gifts">Giveaways</option>
        <option value="nodeals">No deals</option>
      </select>
    </label>
    <label><input type="checkbox" data-k="hideSeen"> Hide seen</label>
    <label><input type="checkbox" data-k="hidePinned"> Hide pinned</label>
    <button data-a="more">Load next page</button>
    <button data-a="markall">Mark all seen</button>
    <span class="lb-count"></span>`;
  list.parentNode.insertBefore(bar, list);

  const head = document.createElement('div');
  head.id = 'bl-list-head';
  head.innerHTML = '<span>Thread</span><span>Replies</span><span>Views</span><span>Started</span>';
  if (!og) list.parentNode.insertBefore(head, list);
  const countEl = bar.querySelector('.lb-count');
  if (!og) head.firstElementChild.appendChild(countEl);

  bar.querySelector('[data-k="sort"]').value = state.sort;
  bar.querySelector('[data-k="show"]').value = state.show;
  bar.querySelector('[data-k="hideSeen"]').checked = state.hideSeen;
  bar.querySelector('[data-k="hidePinned"]').checked = state.hidePinned;

  bar.addEventListener('change', (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    state[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (k === 'show') fills = 0;
    save();
    glide(render);
  });

  // Logged-in rows link to the last comment. Guest rows link to the first post, so work out the last page.
  const PER_PAGE = 30;
  const lastCommentUrl = (li, href) => {
    if (href.includes('#')) return href;
    const exact = +(li.querySelector('.CommentCount .Number')?.title.match(/[\d,]+/)?.[0].replace(/,/g, '') || 0) || comments(li);
    return `${href.replace(/\/p\d+$/, '')}/p${Math.ceil(exact / PER_PAGE) || 1}#latest`;
  };

  // ---- compact row: rebuild the meta line as columns ----
  const cell = (cls) => { const el = document.createElement('div'); el.className = `bl-cell ${cls}`; return el; };

  const compact = (li) => {
    const content = li.querySelector('.ItemContent');
    const title = li.querySelector('.Title');
    if (!content || !title) return;
    const led = document.createElement('span');
    led.className = 'bl-led';
    led.setAttribute('aria-hidden', 'true');
    li.prepend(led);
    const main = document.createElement('div');
    main.className = 'bl-main';
    title.before(main);
    main.appendChild(title);

    const sub = document.createElement('div');
    sub.className = 'bl-sub';
    const cat = li.querySelector('.Meta-Discussion .Category a');
    if (cat) {
      const name = cat.cloneNode(true);
      name.className = 'bl-cat';
      sub.appendChild(name);
    }
    const tag = kindTag(li);
    if (tag) sub.appendChild(tag);
    const author = li.querySelector('.DiscussionAuthor a');
    if (author) sub.appendChild(author.cloneNode(true));
    if (isPinned(li)) {
      const pin = document.createElement('span');
      pin.textContent = 'Pinned';
      sub.appendChild(pin);
    }
    const fresh = li.querySelector('.Meta-Discussion .HasNew');
    if (fresh) {
      const n = document.createElement('span');
      n.className = 'bl-new';
      n.textContent = fresh.textContent.trim();
      sub.appendChild(n);
    }
    main.appendChild(sub);

    // Third line, like the old vBulletin boards: last comment by, when, and a jump to it.
    const link = title.querySelector('a');
    const line = document.createElement('div');
    line.className = 'bl-lastline';
    const ms = replyTime(li);
    if (comments(li) > 0 && ms) {
      const latest = lastCommentUrl(li, link?.getAttribute('href') || '');
      line.append('Last comment');
      const by = li.querySelector('.LastCommentBy a');
      if (by) {
        const span = document.createElement('span');
        span.className = 'bl-by';
        span.append(' by ', by.cloneNode(true));
        line.appendChild(span);
      }
      line.append(' on ');
      const when = document.createElement('a');
      when.className = 'bl-when';
      when.href = latest;
      when.textContent = stamp(ms);
      when.title = 'Go to the last comment';
      const go = document.createElement('a');
      go.className = 'bl-go';
      go.href = latest;
      go.title = 'Go to the last comment';
      go.setAttribute('aria-label', 'Go to the last comment');
      line.append(when, go);
    } else {
      line.textContent = 'No replies yet';
    }
    main.appendChild(line);
    // The title opens the first post. Without /p1 the site can resume at the last page you read.
    if (link) link.setAttribute('href', (link.getAttribute('href') || '').replace(/(\/p\d+)?(#.*)?$/, '/p1'));

    const replies = cell('bl-replies');
    replies.innerHTML = '<b></b>';
    replies.firstChild.textContent = li.querySelector('.CommentCount .Number')?.textContent.trim() || '0';
    const views = cell('bl-views');
    views.textContent = li.querySelector('.ViewCount .Number')?.textContent.trim() || '0';
    const start = cell('bl-started');
    content.append(replies, views, start);
  };

  // OG keeps the stock row. The title opens the first post, and the date and arrow jump to the last comment.
  const ogRow = (li) => {
    const link = li.querySelector('.Title a');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    const time = li.querySelector('.LastCommentDate time');
    if (time && comments(li) > 0) {
      const latest = lastCommentUrl(li, href);
      const when = document.createElement('a');
      when.className = 'bl-when';
      when.href = latest;
      when.title = 'Go to the last comment';
      time.before(when);
      when.appendChild(time);
      const go = document.createElement('a');
      go.className = 'bl-go';
      go.href = latest;
      go.title = 'Go to the last comment';
      go.setAttribute('aria-label', 'Go to the last comment');
      when.after(go);
    }
    link.setAttribute('href', href.replace(/(\/p\d+)?(#.*)?$/, '/p1'));
    const tag = kindTag(li);
    if (tag) link.after(' ', tag);
  };

  // ---- per-row "mark seen" button + click tracking ----
  const decorate = (li) => {
    if (li.dataset.lb) return;
    li.dataset.lb = '1';
    if (og) {
      ogRow(li);
      li.querySelectorAll('.Title a, .bl-when, .bl-go').forEach((a) => a.addEventListener('mousedown', () => markSeen(li)));
      return;
    }
    compact(li);
    const x = document.createElement('button');
    x.className = 'lb-x';
    x.type = 'button';
    x.title = 'Mark seen';
    x.setAttribute('aria-label', 'Mark seen');
    x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); markSeen(li); render(); });
    li.querySelector('.Options')?.appendChild(x);
    li.querySelectorAll('.Title a, .bl-when, .bl-go').forEach((a) => a.addEventListener('mousedown', () => markSeen(li)));
    paintDates(li);
    watcher.observe(li);
  };

  const paintDates = (li) => {
    const el = li.querySelector('.bl-started');
    if (!el) return;
    const ms = started[idOf(li)];
    el.textContent = ms ? ago(ms) : '…';
    el.title = ms ? full(ms) : '';
  };

  // Start dates aren't in the list, so fetch page 1 of threads you scroll past.
  // Slow and cached forever, so the site doesn't rate-limit you. LowEndSpirit allows less: one at a time, a longer gap.
  const queue = [];
  let running = 0;
  const LANES = les ? 1 : 2;
  const GAP = les ? 1500 : 400;
  const pump = () => {
    if (backingOff()) return;
    while (running < LANES && queue.length) {
      const li = queue.shift();
      const id = idOf(li);
      if (started[id]) { paintDates(li); continue; }
      running++;
      politeFetch(`/discussion/${id}`, { anon: true })
        .then((r) => r.text())
        .then((html) => {
          const t = firstPostTime(new DOMParser().parseFromString(html, 'text/html'));
          if (t) { started[id] = t; saveStarted(); }
        })
        .catch(() => {})
        .finally(() => { paintDates(li); setTimeout(() => { running--; pump(); }, GAP); });
    }
  };
  const watcher = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      watcher.unobserve(e.target);
      if (!started[idOf(e.target)]) { queue.push(e.target); pump(); }
    });
  }, { rootMargin: '300px' });

  // Rows glide to their new place. Off-screen rows just jump, to save work.
  const glide = (change) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { change(); return; }
    const near = (top) => top > -innerHeight && top < innerHeight * 2;
    const rows = [...list.querySelectorAll('li.ItemDiscussion')];
    const before = new Map(rows.map((li) => [li, li.offsetParent ? li.getBoundingClientRect().top : null]));
    change();
    rows.forEach((li) => {
      const from = before.get(li);
      if (from === null || !li.offsetParent) return;
      const to = li.getBoundingClientRect().top;
      if (from !== to && near(to)) {
        li.animate([{ transform: `translateY(${from - to}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.16,1,.3,1)' });
      }
    });
  };

  const render = () => {
    const items = [...list.querySelectorAll('li.ItemDiscussion')];
    items.forEach(decorate);
    const cmp = {
      reply: (a, b) => replyTime(b) - replyTime(a),
      created: (a, b) => idOf(b) - idOf(a),
      oldest: (a, b) => idOf(a) - idOf(b),
      comments: (a, b) => comments(b) - comments(a),
    }[state.sort];
    items.sort(cmp).forEach((li) => list.appendChild(li));
    let shown = 0;
    items.forEach((li) => {
      const seen = isSeen(li);
      li.classList.toggle('lb-seen', seen);
      li.classList.toggle('bl-unread', !seen && comments(li) > 0);
      // Your own threads never hide with Hide seen.
      const hide = (state.hideSeen && seen && !isMine(li)) || (state.hidePinned && isPinned(li)) || !shows(li) || Boolean(window.__letBetterBlock?.hidesRow(li));
      li.classList.toggle('lb-hide', hide);
      if (!hide) shown++;
    });
    countEl.textContent = `${shown} of ${items.length} shown`;
    // The finder pulls in a few more pages when one page holds few matches: 4 on LowEndTalk, 2 on LowEndSpirit.
    if ((state.show === 'deals' || state.show === 'gifts') && shown < 15 && fills < (les ? 2 : 4) && nextUrl && !loading && !backingOff()) {
      fills++;
      setTimeout(loadMore, 1500);
    }
  };

  // ---- load more pages ----
  const moreBtn = bar.querySelector('[data-a="more"]');
  if (!nextUrl) moreBtn.disabled = true;
  const loadMore = async () => {
    if (!nextUrl || loading) return;
    loading = true;
    moreBtn.disabled = true;
    moreBtn.textContent = 'Loading…';
    try {
      // A click always loads; only automatic reads wait out a slow-down.
      const html = await (await politeFetch(nextUrl, { background: false })).text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const have = new Set([...list.children].map((li) => li.id));
      doc.querySelectorAll('ul.Discussions li.ItemDiscussion').forEach((li) => {
        if (!have.has(li.id)) list.appendChild(document.importNode(li, true));
      });
      nextUrl = nextOf(doc);
    } catch (err) {
      console.error('BetterLET:', err);
    }
    moreBtn.textContent = 'Load next page';
    moreBtn.disabled = !nextUrl;
    loading = false;
    render();
  };
  moreBtn.addEventListener('click', loadMore);

  // Blocking or unblocking someone updates the list and its count.
  addEventListener('bl-blocklist-change', () => glide(render));

  // A thread opened in another tab updates this list too.
  addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    state.opened = mergeOpened(state.opened, load().opened);
    render();
  });
  // Coming back to the list (the Back button, or another tab) shows threads opened meanwhile as seen.
  const refresh = () => { state.opened = mergeOpened(state.opened, load().opened); render(); };
  addEventListener('pageshow', (e) => { if (e.persisted) refresh(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });

  bar.querySelector('[data-a="markall"]').addEventListener('click', () => {
    list.querySelectorAll('li.ItemDiscussion:not(.lb-hide)').forEach(markSeen);
    glide(render);
  });

  render();
})();
