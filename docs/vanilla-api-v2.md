# LowEndTalk: data sources

Measured by navigating the site signed in and recording what each page requests.
Ads, images, fonts and script files are left out.

## The finding

The site's pages are delivered whole by the server. They do **not** fetch their content from the JSON API.
Across discussions, categories, threads, profiles, search, inbox, bookmarks, the provider
directory, the leaderboard and the account pages, the site made only these API calls:

| Call | Made when |
| --- | --- |
| `POST /api/v2/tick` | every page load |
| `POST /notifications/inform` | every page load |
| `GET /api/v2/notification-preferences/schema` | offers and preferences pages |
| `GET /api/v2/notification-preferences/{userID}` | offers and preferences pages |
| `GET /api/v2/config?select=profile.editEmails,password.minLength` | profile edit |
| `GET /api/v2/users/{me}/?expand[]=all` | profile edit |
| `GET /api/v2/users/{me}/time-zone` | profile edit |
| `GET /api/v2/locales` | preferences page |
| `POST /plugin/tiles` | inbox, a ping |

So there are two kinds of source, and the assistant has a kind of tool for each.

## Source 1: the JSON API

Thread data is not on the API's callers' list above, but the API serves it directly when asked.
Every call runs inside the signed-in forum tab, same origin.

| Path | Returns |
| --- | --- |
| `/api/v2/discussions?limit=&page=` | discussions, each with the whole first post |
| `/api/v2/discussions/{id}` | one discussion |
| `/api/v2/comments?discussionID=&limit=&page=` | a thread's comments |
| `/api/v2/search?query=&limit=&sort=-dateInserted` | post hits, with `bodyPlainText` and `dateInserted` |
| `/api/v2/categories?limit=100` | categories with counts |
| `/api/v2/users/{id}` | one member |
| `/api/v2/users?name=&limit=` | find a member by name |
| `/api/v2/users/{id}/discussions` | a member's threads |
| `/api/v2/users/{id}/comments` | a member's comments |

Not present on this install: `/api/v2/openapi/v3`, `/api/v2/site`, `/api/v2/tags`, `/api/v2/profile`.
`/api/v2/discussions/{id}/participants` is not present either.

## Source 2: pages delivered whole

These have no API call of their own. They are fetched in the forum tab with its session,
and read as text. Navigation, ads and images are removed before the text is returned.

| Page | Holds |
| --- | --- |
| `/messages/inbox` | sender, first line, message count, date |
| `/messages/{id}` | one conversation |
| `/discussions/bookmarked` | the member's bookmarks |
| `/providers` | the provider directory: 748 providers, verified, representative, offers, votes |
| `/leaderboard` | most thanked members, and top offers with votes |

## Rules

- A page that is not a thread adds a view or marks a thread read when it is fetched signed in.
  The page tools are only used when the person asks for that page.
- `/notifications` and `/discussions/unread` return 404 at those addresses. The notification
  list is a flyout on every page, not its own address.
