<p align="center">
  <img src="docs/media/icon128.png" width="96" alt="BetterLET icon">
</p>

<h1 align="center">BetterLET</h1>

<p align="center">
  <strong>LowEndTalk and LowEndSpirit, rebuilt in your browser.</strong><br>
  A browser extension that gives both forums a real layout, real scanning, and two real themes.<br><br>
  Works in Chromium based browsers and Firefox.
</p>

<p align="center">
  <img src="docs/media/before-after.gif" width="640" alt="Wipe from the stock LowEndTalk thread list to BetterLET">
</p>

## Features

- **Two forums:** LowEndTalk and LowEndSpirit, with the same features on both
- **Three designs:** OG, V1, and V2, each with Auto, Light, and Dark themes
- **Settings gear:** design, theme, and signatures in one menu
- **Better thread list:** status lights, last comment details, sorting, hide seen, and load next page
- **Better navigation:** titles open the first post, and the date jumps to the last comment
- **Deal and giveaway finder:** show only deals, only giveaways, or no deals, with tags on each thread
- **Thread previews:** hover a title to read the first post
- **Your threads in the sidebar:** threads you started and threads you posted in
- **Better threads:** Thanks button, Ctrl+Enter to post, clean polls, and clear quotes
- **Dashboard:** your counts, threads, and bookmarks on one page
- **Cleaner pages:** rebuilt Categories, Profile, Settings, and Drafts
- **User hover cards:** roles, join date, activity, thanks, and karma on LowEndSpirit
- **Your own block list:** hide someone's threads, comments, messages, and quotes of them, from their profile, hover card, or post
- **Fits every screen:** wide monitors, older laptops, and phones
- **Respects the ads:** ads always show, and nothing conflicts with your own ad blocker
- **One-click updates:** alerts, a built-in changelog, and every file checked before install
- **Assistant side panel:** ask about the forums, using the Claude account you are already signed into, with read-only forum tools (Chromium)

## Install

1. Download the latest zip from [Releases](https://github.com/gfsaaser24/BetterLET/releases) and unzip it.
2. Move the folder somewhere it can stay, such as `Documents\BetterLET`. Keep it there. Chrome runs the extension from this folder.
3. Open `chrome://extensions` and turn on **Developer mode**. Leave it on.
4. Click **Load unpacked** and pick the folder with `manifest.json`.
5. Open [LowEndTalk](https://lowendtalk.com/categories/requests) or [LowEndSpirit](https://lowendspirit.com/discussions).

### Firefox

BetterLET needs Firefox 142 or newer. Mozilla has not signed it, so how it installs depends on your Firefox.

**Firefox Developer Edition, Nightly or ESR: installs for good, and updates itself**

1. Open `about:config`, search for `xpinstall.signatures.required`, and set it to `false`. Only these three versions of Firefox allow this.
2. Download `betterlet-<version>.xpi` from the latest [release](https://github.com/gfsaaser24/BetterLET/releases/latest).
3. Open `about:addons`, click the gear, choose **Install Add-on From File**, and pick the `.xpi`.
4. Open [LowEndTalk](https://lowendtalk.com/categories/requests) or [LowEndSpirit](https://lowendspirit.com/discussions).

Firefox checks for new versions by itself and installs them. You can also check now from `about:addons`: gear, **Check for Updates**.

**Regular Firefox: until the next restart**

1. Download the `.xpi` from the latest [release](https://github.com/gfsaaser24/BetterLET/releases/latest).
2. Open `about:debugging#/runtime/this-firefox` and click **Load Temporary Add-on**.
3. Pick the `.xpi`.

Firefox removes temporary add-ons when it restarts, so you load it again after each restart. To update, load the new `.xpi` the same way.

## Updates

BetterLET checks for a new version every 6 hours. When one is out, you see it in the toolbar menu, in the gear, and in a bar on the forum.

### One-time setup

A welcome tab opens when you install. To set up updates there:

1. Click **Choose folder**.
2. Pick the same folder you chose under Load unpacked. To find it, open `chrome://extensions`, click **Details** on BetterLET, and look under **Source**.
3. Click **Allow** when Chrome asks to let BetterLET edit files.

Chrome does not tell extensions where they are stored, so this step cannot be skipped. BetterLET can only touch the folder you pick.

You can do this later: the gear has **Updates and changelog**, and the toolbar menu has **Update now**.

### Each update

1. Click **Update now**.
2. Click **Allow** if Chrome asks again. It can ask after a restart.
3. BetterLET installs the files and reloads itself. If it does not come back, click reload on its card in `chrome://extensions`.
4. Refresh any open LowEndTalk or LowEndSpirit tabs.

### What to change, if anything

| Your setup | What to do |
|---|---|
| Normal zip install | Nothing beyond the setup above. |
| Folder is the top of Documents, Downloads, or Desktop, or inside AppData | Chrome will not allow that folder. Move BetterLET into its own folder, then load it again. |
| You cloned the repo | Automatic updates are off, so a local git repo is never overwritten. Run `git pull` and click reload. |
| You moved or renamed the folder | Load it again with Load unpacked, then click **Choose folder** again. |
| "That is a copy of BetterLET" | You picked the wrong folder. Check **Source** in Details and pick that one. |
| You would rather not use it | Skip the setup. Download the zip from the update page, replace the files in your folder, and click reload. |
| You turned off Developer mode | Chrome may turn off the extension. Turn it back on. |

Your settings are kept across updates. Files come only from this repo at the release tag, and each is checked against its SHA-256 hash before anything is written.

## Assistant

Chromium only. Open it from the toolbar menu or with `Alt+Shift+A`. It docks on the right and answers questions about either forum from live data. It reads the page you have open, searches post bodies, opens a thread in full, and can ask the forum's own API for counts, members and categories.

It uses the Claude session already open in this browser. There is no second login and no key to paste. BetterLET never reads your cookie or password: it asks Claude from Claude's own page, the way the site does.

- **Model:** a picker sits in the chat bar. Opus 5.5 is the default, and Custom takes any model id.
- **Temporary chats:** each Claude chat starts temporary, so it does not appear in your Claude history.
- **Chats:** saved on this computer only. **Chats** lists them; open one to read it.
- **Resume:** a resumed chat re-sends its history, and the panel says what that costs in tokens before it sends. The counter in the chat bar is the running total.
- **Sources:** a link is kept only if a tool returned that thread. Anything else is removed and counted.

The assistant reads the forum page you already have open, in your own session. It makes no extra request and opens no tab. Answers come from that page only. When a listing does not hold the plan, the assistant says so instead of guessing.

## Privacy

Your settings stay in your browser. BetterLET checks for updates every 6 hours at its own Cloudflare Worker, which sees your IP address like any website does. Updates download from this GitHub repo. V2 loads its font from Fontshare.

The assistant sends your question and the forum text it reads to the model you pick. Claude is asked from Claude's own page, under the session you already have there. ChatGPT is asked through Sign in with ChatGPT, by a small companion that runs on this computer and holds the tokens. BetterLET reads no cookie, password, or key, and stores no token. Chats are stored in this browser only. Forum reads run inside a forum tab you already have open, so they use your forum session and add no tab.

Browser permissions: storage, alarms, side panel, scripting, and tabs.

## Development

Plain JavaScript and CSS, with no build step. To ship a release, write the user-facing changes in `RELEASE_NOTES.md`, raise the version in `manifest.json`, and merge to `main`: the Release workflow does the rest. Internal changes do not get a release. A release file list lives in `.github/workflows/release.yml`, so add new extension files there. See `cloud/` for the update Worker and changelog page. Read [DESIGN.md](DESIGN.md) before changing anything visual.

## License

[MIT](LICENSE)
