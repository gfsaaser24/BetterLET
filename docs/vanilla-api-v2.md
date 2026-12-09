# LowEndTalk API v2

Live shapes, read in the browser. Every call is a GET from inside an open forum tab,
with the tab's own session. The extension never calls these from a worker.

Base: `https://lowendtalk.com` (LowEndSpirit runs the same software at `https://lowendspirit.com`).

## Confirmed

| Path | Returns |
| --- | --- |
| `/api/v2/discussions?limit=20&page=1` | Array of discussions. `discussionID`, `name`, `body` (HTML), `dateInserted`, `insertUser`, `countComments` |
| `/api/v2/discussions/{id}` | One discussion. Same fields, `body` is the whole first post |
| `/api/v2/comments?discussionID={id}&limit=10` | Array of comments. `commentID`, `discussionID`, `name`, `body`, `dateInserted`, `insertUser` |
| `/api/v2/search?query=2GB&limit=50&sort=-dateInserted` | Array of hits. `recordType`, `body`, `bodyPlainText`, `recordID`, `name`, `url`, `dateInserted`, `discussionID` |
| `/api/v2/categories?limit=20` | Array of categories. `categoryID`, `name`, `description`, `urlcode`, `url`, `countDiscussions`, `countComments` |
| `/api/v2/users/{id}` | One user. `userID`, `name`, `points`, `dateInserted`, `dateLastActive`, `countDiscussions`, `countComments`, `countVisits`, `banned`, `private` |

## Not found

`/api/v2/site`, `/api/v2/tags`, `/api/v2/profile`, `/api/v2/discussions/{id}/participants` return 404.

## Parameters seen

- `limit`, `page` — paging, server-capped.
- `sort` — `-dateInserted` for newest first.
- `query` — search term.
- `discussionID` — comments for one thread.

## Body format

`body` is HTML. `search` also returns `bodyPlainText`, which is cleaner.
The extension converts HTML with `htmlToText` and collects image URLs with `htmlImages`.

## Access

The extension tool `forum_api` takes one of these paths. It is GET only, `/api/v2/` only,
and refuses `authenticate`, `tokens` and `sessions`.
