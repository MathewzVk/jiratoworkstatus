# Jira API verification notes (Phase 2, December 2026)

Endpoints verified against the current Atlassian documentation
(`developer.atlassian.com/cloud/jira/platform/rest/v3`). Differences and
additions relative to design document v2.1 Section 6.2:

| Endpoint | Verified contract | Difference vs the design doc |
|---|---|---|
| `GET /rest/api/3/search/jql` | `nextPageToken` pagination, `isLast` on last page; JQL must be bounded; legacy `/rest/api/3/search` is fully removed on Cloud | None — matches the doc |
| `GET /rest/api/3/issue/{key}/worklog` | Classic `startAt`/`maxResults`/`total` pagination. Supports server-side `startedAfter`/`startedBefore` (epoch ms) — used as a widened window; exact IST assignment still happens client-side | Doc does not mention the server-side filters (implementation detail only) |
| `GET /rest/api/3/worklog/updated` | Paginated: 1000 ids/page, oldest→youngest; follow the absolute `nextPage` URL until `lastPage: true`. **Site-wide — not author-scoped** (the user emphasised this; author filtering after hydration is mandatory). Does not return the final minute before the request | Doc doesn't detail pagination; author-scope caveat now explicit |
| `GET /rest/api/3/worklog/deleted` | Same shape as `/updated` | **Not in the design doc — addition.** A deleted worklog changes a processed day just as much as an updated one, so the sweep covers deletions too |
| `POST /rest/api/3/worklog/list` | Body `{ids: [int]}`, max 1000 per call; returns hydrated worklog objects incl. `author.accountId`, `issueId`, `started`, `timeSpentSeconds`, `updated` | None |
| worklog `comment` field | Atlassian Document Format JSON, not plain text | Doc silent; `adfDocToText()` extracts plain text for descriptions |

Empirically verified live against `https://sixdee.atlassian.net` (2026-12-14):

- `worklogAuthor = currentUser()` and explicit-accountId variants are valid
  JQL and return correct results — proven by control experiment: a colleague's
  accountId returns their issues.
- `worklogDate = "YYYY-MM-DD"` and ranged `>=`/`<=` forms accepted.

Additional JQL fact verified during Phase 2: native Jira Cloud JQL **cannot
search issues by comment author** — `commentedBy`/`commentedOn` are
ScriptRunner app extensions, not native JQL. `scripts/list-touched-projects.js`
therefore uses native `(assignee|reporter|watcher = currentUser())` candidates
(commenting auto-adds a watcher in default Jira) and confirms actual comments
by scanning comment authors client-side.

## ⚠ Material finding — open item #13

As of 2026-12-14: **zero worklogs authored by the user's accountId are
visible anywhere on the site** (unbounded `worklogAuthor` query, plus zero
of the 38 site-wide worklog updates in the preceding 7 days). The retrieval
pipeline is correct and proven; the source data does not currently exist.
This is the exact question of open item #13 ("are Jira worklogs consistently
recorded?") and is a blocker for the Phase 2 exit criterion of comparing 5
real sample days — pending user clarification (worklogs not yet logged,
logged through a third-party app such as Tempo that does not create native
Jira worklogs, or a different account).
