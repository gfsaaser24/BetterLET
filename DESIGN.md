# Design System: BetterLET

This file is the rule book. `styles.css` holds the tokens. If the two disagree, fix them in the same change.

## OG

A third choice on the same switch. It is the stock page: stock layout, stock pages, stock fonts, and no left sidebar. Our features sit on top: hover cards, Phosphor icons, the toolbar, the title opening the first post, the date and arrow jumping to the last comment, Thanks beside Quote, closed signatures, and Ctrl+Enter.

OG does not set `html.bl-on`, so no V1 or V2 layout applies. Its small layer is in `styles.css` under `html.bl-og`. Dark is the site's own dark mode, so changing theme or leaving OG reloads the page. Its gear sits in the green bar, left of the search box and level with it.

## Two forums

BetterLET runs on LowEndTalk and LowEndSpirit. `early.js` sets `html.bl-site-let` or `html.bl-site-les`. Both run Vanilla, so the inside markup (thread list, threads, composer, profiles) is the same and every shared rule and feature works on both.

The page frame is not the same. LowEndTalk has `#Head`, `#Body > .Row` with `#Panel`, and `#Foot`. LowEndSpirit runs the Keystone theme: `#MainHeader`, then `main.MainContent` and `aside.Panel` in a `.Frame-row`, then `.Frame-footer`. `content.js` finds each part per site in one `frame` object. On LowEndSpirit in V1 and V2 the main column also gets `.ContentColumn`, and the row and sidebar get `.bl-les-row` and `.bl-les-panel`. The LowEndSpirit frame has its own section in `styles.css`. Never change a LowEndTalk frame rule to fit LowEndSpirit.

LowEndSpirit specifics: the header stays a green brand bar: the accent green in light (white text 6.6:1) and the surface in dark. The logo image has the site green baked in, so it shows as a rounded badge. The gear is 38px, level with the sign-in buttons. The site's vote triangles become drawn carets in 28px controls, and the sidebar search uses the same magnifier as LowEndTalk's. The right column is 300px, because the site's image grid is two 150px squares. The gear sits in the header, left of the sign-in links or member menu. The site's fixed header has z-index 2, so we raise it to `--bl-z-head`, or the toolbar covers the gear menu. The sidebar has no categories box, so V1 and V2 build one in the left rail from `/categories` (same classes as LowEndTalk's box, cached a day in `letBetter.cats`). The gear is the only theme and flair control. The site's theme menu (five themes, swapped without a reload) and its karma flair slider are hidden in every design. `early.js` removes site theme files on load and keeps watching the head for the whole visit. OG adds the site's own `dark.css`, last in the head, when our theme is dark. Body classes are kept in step: `theme-dark` for site plugins, and `les-karma-negative-only` or `les-karma-off` for the flair mode.

Karma flair is CSS on the site's side: rows and posts carry `les-karma-glow-1` to `-11` (good) or `les-karma-grey-1` to `-5` (low), and body classes pick the mode. So the member's server setting does not matter. The gear's Karma flair (On, Bad karma only, Off, saved in `letBetter.flair`) sets the body class and `html.bl-flair-*`. V1 and V2 draw their own flair: a soft tint in the site's level color, fading out by mid-row (no stripe, so it never competes with the status lights), and low karma fades by the site's own rules. The site's pixel corners, runner and skulls show in OG only. Any new extension file must also go in the `files=` list in `.github/workflows/release.yml`, or updates will miss it.

## Page reads

Every read of another page goes through `politeFetch` (content.js and popovers.js). A 429 or 503, or LowEndSpirit bouncing a request to `/categories`, stops all background reads for 10 minutes (`letBetter.backoff`). A click on Load next page still loads. LowEndSpirit allows fewer requests than LowEndTalk: start dates load one at a time with a 1.5s gap, and the finder auto-loads at most 2 pages. Test against the live forums sparingly; the test browser shares the user's IP.

## Finder, previews, rail lists

**Finder.** The toolbar's Show menu: All, Deals, Giveaways, No deals, saved in `letBetter.v1`. A thread's kind comes from its category first (offer and giveaway categories of both forums), then from words in its title. Requests, help and similar categories never count as deals. Kinds show as small outline tags: accent for Deal, danger tone for Giveaway. With Deals or Giveaways on, the list loads up to 4 more pages (2 on LowEndSpirit) when fewer than 15 threads match.

**Thread previews.** Hovering a thread title in a list, the rail, the dashboard or the offers panel opens the hover card wide (440px) with the first post as plain text: no quotes, spoilers or signatures, about 650 characters. Links inside posts get no preview. Page 1 is fetched once per thread per page view.

**Rail lists.** V1 and V2, signed in: My threads (`/profile/discussions`) and Posted in (`/profile/comments`, one row per thread, linking to your latest comment there). Without a name, both pages show the signed-in member; the name from the header is only a fallback. Neither forum has a participated page. Both lists are cached 5 minutes in `letBetter.rail`, per forum. OG has no rail, so no lists.

## Block list

`block.js` keeps your own block list, per forum, in this browser (`letBetter.blocked`, keyed by lower-case profile name). Block buttons: a quiet Prohibit icon beside the name on every post (shows on hover and focus), a button under the name on a profile page, and a button on the hover card. Every one opens a confirm dialog (`<dialog>`, Cancel and Block); blocking yourself is not possible.

What a block hides, in every design: their threads in lists (counted as hidden in the toolbar count), their comments, their posts quoted by others (a quote's only author mark is the "@name said:" line), and their name in "Last comment by". A thread they started, opened directly, shows a one-line notice with Unblock instead of the first post. The gear's Blocked people lists everyone with Unblock. A watcher re-applies the list to rows and comments added later.

Messages: a conversation is hidden (inbox, inbox dropdown) only when every other person in it is blocked; in a group chat with anyone else, only the blocked person's messages go. A conversation page where everyone else is blocked shows a one-line notice. When the inbox badge shows unread, BetterLET reads the inbox (at most every 10 minutes, respecting the slow-down key) and opens each unread fully-blocked conversation in the background, one at a time. Opening is what marks it read on the forum; no action link is used. The badge drops on the current page at once.

## Page numbers

Plain numbers with no boxes, in every design and theme. The current page is bold in the accent color. They always sit on their own row, clear of the cards above and below.

## Quotes

One style in posts, messages, and previews: `--bl-surface2` fill with a 3px left bar. A nested quote flips to `--bl-surface`. Previews sit on `--bl-surface`, so quotes stand out there too.

## Updates

`Release` workflow: a new version in `manifest.json` on main becomes a GitHub release with `release.json` (file list and SHA-256 hashes). The release fires a signed webhook to the `betterlet-updates` Worker, which saves the notes from the signed webhook and the file list from the release in KV. It avoids GitHub's API, which rate limits Cloudflare's addresses. `background.js` checks the Worker every 6 hours. The toolbar menu, the gear, and a bar above the content show the update.

Files only ever come from the repo at the release tag, and each must match its hash. Chrome does not give extensions their folder path, so the user picks the folder once, and a marker file proves it is the loaded one. Source for the Worker and changelog page is in `cloud/`. The forum page blocks outside frames, so the changelog frame lives only in extension pages.

## Settings gear

One gear to the left of the search box, in every design. Its menu holds Design (OG, V1, V2), Theme (Auto, Light, Dark), and Signatures (Expanded, Collapsed). A check mark shows the current choice. Clicking an item applies it.

## Dashboard

`/discussions#dashboard`, linked in the top menu when signed in. It shows counts, then My threads and Bookmarks with new replies first. It only reads list pages, and it never opens the notifications page by itself.

## Assistant

A side panel, not a page. No tab, no overlay, no floating bubble: it lives where the browser puts side panels and survives tab switches. Chromium only, because Firefox has no side panel API.

The panel is one column: status bar, transcript, composer. The transcript holds four kinds of row: your message, the answer, a tool row, and a rule. Tool rows are closed `details`, so a long read never pushes the answer off screen. The rule marks where a closed chat ended and carries the token cost of resuming it.

The model picker sits in the composer, not behind the gear, because the model changes the answer and the answer is what the user came for. Opus 5.5 is the default and Fable is filtered out.

Transport: the panel asks the provider's own page to make the request, so the browser's existing session applies and no key is stored. Claude chats are created with `is_temporary: true`. Chats are kept in IndexedDB (`betterlet-assistant`), not `chrome.storage`, which has a small quota and no per-record index.

The tool loop is a JSON convention, not native tool blocks: `{"tool":"...","args":{...}}` in the reply, a compact result as the next message. Claude's `/completion` endpoint accepts custom `tools` but exposes no `tool_result` channel, and `tool_choice` is rejected.

Trust: a markdown link survives only if its thread id came back from a tool, and the number of removed links is shown. Forum data comes from the site's own JSON API (`/api/v2/`), called from inside a forum tab that is already open, so the call carries the user's session and opens nothing.

## V2 trial

The design choice is in the settings gear. It is saved in `letBetter.design`. V2 matches LowEndBox: General Sans from Fontshare, 16px text, green `#05872f`, 2px corners, thin gray borders, a white page on mint, no glass, no rack rails, round avatars.

V2 is only a token and spacing layer at the end of `styles.css` under `html.bl-v2`. All markup and features are shared, so every new feature works in both. Sections below describe V1 unless they say otherwise. If V2 wins, its tokens become the base and the switch goes away.

## 1. The idea

**The rack.** LowEndTalk is where people buy and run small servers, so the forum reads like a server rack at night. The thread list is a rack: mounting rails down both sides, one thread per unit, and a status light on each unit. A lit light means you have not opened it, or it has new replies since you did.

- **Signature:** the rack rails and status lights. Nothing else competes with them.
- **Heritage:** green stays. It is the site's own colour, deepened and made tonal.

## 2. Hard rule: the ads

The site lives on ads, and the owner asked that BetterLET never hide them. No rule may hide, shrink, cover or restyle them. The header stops before the ad column, so it never sits over an ad. When a separate ad blocker hides or strips them, the empty column closes (`fitPanel` in `content.js`). Ctrl+Shift+M hides or shows the ad blocks for that browser (`html.bl-ads-off`). It has no menu item and is not in the README.

## 3. Colour

One family of tinted green neutrals and one accent. Never a cool blue charcoal, cream, or stock gray.

| Token | Role | Light | Dark |
|---|---|---|---|
| `--bl-bg` | Page | `#eaf0e8` | `#0a0f0b` |
| `--bl-surface` | Rows, panels | `#f7faf5` | `#111813` |
| `--bl-surface2` | Hover, quotes, controls | `#e1e9de` | `#18211a` |
| `--bl-line` | Self-coloured edges | `rgba(23,61,39,.14)` | `rgba(190,235,200,.11)` |
| `--bl-ink` | Main text | `#14231a` | `#e4efe5` |
| `--bl-muted` | Secondary text | `#4d5f53` | `#93a697` |
| `--bl-accent` | Links, active items | `#1c6b3f` | `#8fdca4` |
| `--bl-led` | Status light | `#1f9d57` | `#6fe08f` |
| `--bl-danger` | Form errors only | `#a3341f` | `#f0a08a` |
| `--bl-field` / `--bl-field-line` | Form fields and their border | `#fff` / `rgba(23,61,39,.34)` | `#0d1310` / `rgba(190,235,200,.24)` |
| `--bl-fill` / `--bl-on-fill` | Primary button | `#173d27` / `#e9f5ea` | `#c9f0cf` / `#0b140e` |

- Body text is at least 4.5:1 on its surface in both themes.
- Colour carries state. It is never decoration.
- Categories are plain text, not coloured pills.

## 4. Theme

Three modes: Auto, Light, Dark. Auto follows the system. The choice is saved in `letBetter.theme`. The control is a text segmented switch in the header, never a sun and moon toggle. The site's moon button is hidden so there is one control. `early.js` keeps the site's own dark mode off in V1 and V2, because its pale text breaks our light themes. OG uses it.

## 5. Type

| Role | Face | Use |
|---|---|---|
| Display and numbers | Bahnschrift, then DIN Alternate, then system | Logo, page titles, counts, column labels |
| Text | Segoe UI Variable, then system-ui | Titles in rows, posts, controls |

Bahnschrift is the DIN face printed on real equipment, and it ships with Windows, so no font files are added.

| Size | Px | Use |
|---|---|---|
| Page title | 24 | `h1`, tracking -0.01em |
| Post text | 15 | Line height 1.6, max 76ch |
| Row title | 14 | Weight 600 |
| Control | 13 | Buttons, rail links |
| Meta | 12 | Secondary row text |

Numbers use `tabular-nums`. Mono is only for code.

## 6. Space, shape, depth

- **Space:** 4px base: 4, 8, 12, 16, 20. Rows are dense. Page gutters are 20.
- **Radius:** 12 for containers, 7 for controls, 4 for avatars.
- **Depth:** tone and self-coloured edges first. One tight shadow is allowed on the glass only. No hover lift, no glow, no halo.

## 7. Glass

Glass is allowed on two parts only: the header island and the list toolbar. Both are sticky, and real content scrolls under them. Never stack glass on glass.

Recipe: `--bl-glass` fill, `blur(18px) saturate(160%)`, inset top highlight, tight shadow. Under `prefers-reduced-transparency` or without `backdrop-filter`, use a solid surface.

## 8. Components

- **Header island:** floating, rounded, sticky. Logo, nav, search, theme switch. One line.
- **Left rail:** account, New Discussion, Quick Links, Categories, thread people. Sticky, and it scrolls on its own. The account box sits outside the scroll so its flyouts are not clipped.
- **Rack list:** rails on both sides. Each row has three lines: title, then category, author and new count, then last comment by, date and time, and a jump arrow. Columns: replies, views, started.
- **Status light:** lit = not opened, or new replies since. Hollow = opened and nothing new. It is state, so it is allowed. It does not pulse or glow. Opened means opened in this browser, or marked "Read" by the forum (opened on any device, nothing new). Background reads of threads (start dates, previews) go out signed out, so they never mark a thread read. The forum's "New" and "Unread" marks never count as opened.
- **Last comment line:** the title opens the first post. The date and the arrow open the last comment, with its whole card below the header. Bold when there are replies you have not seen. A thread with no replies says so.
- **Settings pages:** one card, max 680 wide. Label above input. One primary Save button. Notification choices are switches drawn on the real checkboxes, so the form is unchanged.
- **Hide seen:** hides opened threads only. Your own threads always stay.
- **Categories:** the same rack. Name, description, threads, replies, latest post. Subcategories join their parent with a curved connector. The whole row is a link.
- **Profile:** one header card. Small avatar, name, edit button, then a spec plate of label over value. Empty warnings are one fact on the plate, not a section.
- **Composer:** one system on new thread, full reply, comment box, message pages, and post edits. Card with 16 padding, label above field, 38 tall inputs, 15px text. Every action button is 36 tall at 14px. Way out on the left, then Preview, Save Draft, and the main action last on the right. Settings pages keep Save on the left under their short forms.
- **Polls:** one card inside the post, with the same bar fill for every option. The plugin's rainbow colors and arrow images stay off. Add a Question and Add an Option are plain buttons.
- **Primary button:** `--bl-fill`. One per view. All other buttons use `--bl-surface2`.
- **Pop-out menus:** 12 radius, 4 padding, rows with 8 radius. Scale in from the top left. No arrow on the account menus.
- **Hover cards:** one shared `#bl-pop` for people. Cards open after 350ms. The card stops at the ad column, so it never covers an ad. Skeleton while loading. Outside text is always plain text, never HTML. People cards never show email.
- **Comment boxes:** Ctrl+Enter or Cmd+Enter sends a comment or message reply. It never sends an empty box.
- **Thanks:** the site's link moves from the date line to the button row beside Quote. The site gives no Thanks link on your own posts, or on one you already thanked.
- **Thread:** posts on `--bl-surface`. Signatures follow the gear setting and are expanded by default. Thanks names stay closed until clicked.

## 9. Motion

Easing: `cubic-bezier(.16,1,.3,1)`. All content is visible by default. Motion never reveals content.

| Moment | What moves | Time |
|---|---|---|
| Row hover | Title and light slide 3px, like a unit pulled from the rack | 240ms |
| Row press | Row scales to .996 | 100ms |
| Sort or filter | Rows glide to their new place (FLIP) | 420ms |
| Theme change | Switch thumb slides, one page-wide crossfade (View Transition) | 260ms |

Never fade colours element by element. That lags on a page this size.

**Page load.** The page stays hidden only until `content.js` finishes, so the old layout never flashes. A thin ring shows only if that takes over 250ms. Most loads show no spinner. A CSS timer reveals the page at 3s even if our script fails.

`prefers-reduced-motion` removes all of it. Buttons never move on hover.

## 10. Layers and icons

**Layers.** Use only these tokens. Never write a raw `z-index`.

| Token | Value | Part |
|---|---|---|
| `--bl-z-bar` | 20 | List toolbar |
| `--bl-z-rail` | 30 | Left rail, so its flyouts open over the toolbar |
| `--bl-z-foot` | 35 | Footer, so the rail slides under it |
| `--bl-z-head` | 40 | Header island |
| `--bl-z-flyout` | 60 | Menus in the content column |
| `--bl-z-pop` | 70 | Hover cards |

- The rail must not move when the page gets taller. Its row reaches behind the footer, so the comment box never drags it.
- Never put `overflow: hidden` on a box that holds a flyout. It cuts the menu off.
- After any layout change, open the account menus and a row menu, then check they sit on top and are whole.

**Icons.** Phosphor, regular weight, one family only. `tools/icons.py` pulls them from jsDelivr at a pinned version and writes them into `styles.css`. The plugin makes no CDN requests. To add an icon, add it to that script and run it. Icons are masks tinted by theme tokens, never image colours.

## 11. Screen sizes

Older, low resolution screens matter most. No page may scroll sideways at any width.

| Width | Layout |
|---|---|
| Over 1400 (V2: over 1500) | Rail, content, ads. Sticky header island beside the ads |
| 1280 to 1400 | Rail, content, ads. Header spans the page above the ads and is not sticky |
| 1041 to 1279 | Narrow rail, content, ads. Same header |
| 641 to 1040 | One column: compact rail, content, ads at full size. Header wraps |
| 640 and under | Same, tighter. Rack rails and list labels drop |

Columns drop as space runs out: Views at 1300, Started at 1180. On Categories: Replies at 1300, Latest at 1180. Ads never shrink.

## 12. Browser surfaces

Text selection, caret, scrollbars, focus rings and `mark` highlights all use the tokens. Keyboard focus shows a 2px accent ring.

## 13. Never do

- Hide or cover ads.
- Change links, form names or action URLs.
- Use purple, blue charcoal, cream, or gradients on text.
- Use pills around metadata, eyebrow labels, or section numbers.
- Use glow, halos, hover lift, or pulsing dots.
- Use a sun and moon toggle.
- Use em dashes in any text we add.
- Hide content behind an animation.
- Add a third glass surface.

## 14. Check before shipping

- Both themes viewed on list, categories, thread, profile, settings, search and post pages.
- Contrast audit run on form pages with the site's dark styles forced on, as a worst case.
- Tested with `styles.css` loaded before the site's CSS, as the real plugin does. Site rules with an ID or `!important` can beat ours, so check them.
- No sideways scroll at 1920, 1366, 1280, 1024, 800 and 375 wide.
- All ads visible at full size.
- Contrast passes in both themes.
- All flyouts open on top and whole.
- Reduced motion and reduced transparency work.
- `styles.css` tokens match this file.
