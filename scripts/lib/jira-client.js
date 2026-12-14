'use strict';
/**
 * Read-only Jira Cloud client for the timesheet automation (Section 6).
 *
 * Endpoint contracts verified against current Atlassian documentation
 * (developer.atlassian.com/cloud/jira/platform/rest/v3, December 2026):
 *   GET  /rest/api/3/search/jql            nextPageToken pagination, isLast flag
 *   GET  /rest/api/3/issue/{key}/worklog   startAt/maxResults/total pagination,
 *                                          startedAfter/startedBefore epoch-ms filters
 *   GET  /rest/api/3/worklog/updated       1000/page, follow nextPage URL until
 *                                          lastPage=true; site-wide — NOT author-scoped
 *   GET  /rest/api/3/worklog/deleted       same shape as /updated (design doc addition:
 *                                          deletions affect processed days too)
 *   POST /rest/api/3/worklog/list          body {ids:[int]}, max 1000 per call
 *
 * Rules enforced here (Section 6.3 and user direction):
 *   - read-only: this client implements no write endpoint
 *   - author filtering by accountId — other people's worklogs on the same
 *     issue are never included
 *   - every started timestamp is converted to Asia/Kolkata before a work
 *     date is assigned
 *   - 429: wait for Retry-After; auth failure (401/403): no retry;
 *     other failures: backoff 30 s / 2 min / 10 min then fail (Section 14)
 *
 * All network/async dependencies are injectable for unit tests.
 */

const { parseJiraTimestamp, istDateString, istTimeString, istEpochMs } = require('./ist-time');

class JiraAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'JiraAuthError';
    this.noRetry = true;
  }
}

class JiraApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'JiraApiError';
    this.status = status;
  }
}

const DEFAULT_BACKOFF_MS = [30000, 120000, 600000]; // Section 14
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 5;
const MAX_SWEEP_PAGES = 50; // safety stop, sweep pagination should converge long before

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Extract readable text from an Atlassian Document Format comment. */
function adfToText(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).filter(Boolean).join('\n');
  const parts = [];
  if (node.type === 'text' && node.text) parts.push(node.text);
  if (node.type === 'hardBreak') parts.push('\n');
  if (Array.isArray(node.content)) {
    const inner = node.content.map(adfToText);
    const isBlock = ['paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'codeBlock'].includes(node.type);
    parts.push(isBlock ? inner.filter(Boolean).join(node.type === 'listItem' ? ' ' : '') : inner.join(''));
  }
  const text = parts.join('');
  // block-level containers are separated by newlines when nested inside a doc
  return text;
}

/** ADF doc -> single string, paragraphs newline-separated, trimmed. */
function adfDocToText(doc) {
  if (!doc || typeof doc !== 'object') return typeof doc === 'string' ? doc : '';
  if (!Array.isArray(doc.content)) return adfToText(doc).trim();
  return doc.content.map(adfToText).map((s) => s.trim()).filter(Boolean).join('\n').trim();
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function createClient(options) {
  const {
    baseUrl,
    email,
    apiToken,
    accountId,
    fetchImpl = fetch,
    sleepImpl = defaultSleep,
    backoffMs = DEFAULT_BACKOFF_MS,
    maxRateLimitRetries = DEFAULT_MAX_RATE_LIMIT_RETRIES,
  } = options;

  const base = String(baseUrl).replace(/\/+$/, '');
  const authHeader = `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`;

  async function rawFetch(url, init) {
    return fetchImpl(url, {
      ...init,
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
        ...(init && init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  }

  /**
   * One logical request with the Section 14 retry policy.
   * `path` may be a full URL (used for sweep nextPage links).
   */
  async function request(path, { method = 'GET', body } = {}) {
    const url = path.startsWith('http') ? path : `${base}${path}`;
    let attempt = 0;
    let rateLimitRetries = 0;

    for (;;) {
      let res;
      try {
        res = await rawFetch(url, { method, body: body ? JSON.stringify(body) : undefined });
      } catch (networkErr) {
        if (attempt < backoffMs.length) {
          await sleepImpl(backoffMs[attempt]);
          attempt += 1;
          continue;
        }
        throw new JiraApiError(`Network failure after retries: ${networkErr.message}`, 0);
      }

      if (res.status === 401 || res.status === 403) {
        throw new JiraAuthError(`Jira authentication failed (HTTP ${res.status}) — check/rotate the API token. No retry.`);
      }

      if (res.status === 429) {
        rateLimitRetries += 1;
        if (rateLimitRetries > maxRateLimitRetries) {
          throw new JiraApiError('Rate limited (429) — Retry-After honoured repeatedly, giving up', 429);
        }
        const retryAfterHeader = res.headers && typeof res.headers.get === 'function'
          ? res.headers.get('retry-after')
          : null;
        const waitMs = retryAfterHeader
          ? Math.max(0, Number.parseFloat(retryAfterHeader) * 1000)
          : backoffMs[Math.min(attempt, backoffMs.length - 1)];
        await sleepImpl(waitMs);
        continue;
      }

      if (res.status >= 500) {
        if (attempt < backoffMs.length) {
          await sleepImpl(backoffMs[attempt]);
          attempt += 1;
          continue;
        }
        throw new JiraApiError(`Jira server error HTTP ${res.status} after retries`, res.status);
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new JiraApiError(`Jira HTTP ${res.status}: ${String(text).slice(0, 300)}`, res.status);
      }

      return res.json();
    }
  }

  /**
   * Enhanced JQL search (GET /rest/api/3/search/jql), paginated by
   * nextPageToken until isLast or the token is absent.
   */
  async function searchJql(jql, fields) {
    const issues = [];
    let nextPageToken;
    for (;;) {
      const params = new URLSearchParams({ jql, maxResults: '100' });
      if (fields && fields.length) params.set('fields', fields.join(','));
      if (nextPageToken) params.set('nextPageToken', nextPageToken);
      const page = await request(`/rest/api/3/search/jql?${params}`);
      issues.push(...(page.issues || []));
      if (page.isLast || !page.nextPageToken) return issues;
      nextPageToken = page.nextPageToken;
    }
  }

  /**
   * Issues on which the current user logged work in a date or date range
   * (YYYY-MM-DD strings, inclusive). JQL shape per Section 6.2.
   */
  function buildWorklogJql(dateFrom, dateTo) {
    if (dateTo && dateTo !== dateFrom) {
      return `worklogAuthor = currentUser() AND worklogDate >= "${dateFrom}" AND worklogDate <= "${dateTo}"`;
    }
    return `worklogAuthor = currentUser() AND worklogDate = "${dateFrom}"`;
  }

  async function searchIssuesWithWorklogs(dateFrom, dateTo) {
    return searchJql(buildWorklogJql(dateFrom, dateTo), ['summary', 'project', 'issuetype', 'status']);
  }

  /** Classic startAt pagination on GET /rest/api/3/issue/{key}/changelog. */
  async function getIssueChangelog(issueKey) {
    const values = [];
    const maxResults = 100;
    let startAt = 0;
    for (;;) {
      const params = new URLSearchParams({ startAt: String(startAt), maxResults: String(maxResults) });
      const page = await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/changelog?${params}`);
      const batch = page.values || [];
      values.push(...batch);
      const total = typeof page.total === 'number' ? page.total : values.length;
      if (batch.length === 0 || startAt + batch.length >= total) return values;
      startAt += batch.length;
    }
  }

  /** Classic startAt pagination on GET /rest/api/3/issue/{key}/comment. */
  async function getIssueComments(issueKey) {
    const comments = [];
    const maxResults = 100;
    let startAt = 0;
    for (;;) {
      const params = new URLSearchParams({ startAt: String(startAt), maxResults: String(maxResults) });
      const page = await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?${params}`);
      const batch = page.comments || [];
      comments.push(...batch);
      const total = typeof page.total === 'number' ? page.total : comments.length;
      if (batch.length === 0 || startAt + batch.length >= total) return comments;
      startAt += batch.length;
    }
  }

  /** Classic startAt pagination on GET /rest/api/3/issue/{key}/worklog. */
  async function getIssueWorklogs(issueKey, { startedAfterMs, startedBeforeMs } = {}) {
    const worklogs = [];
    const maxResults = 100;
    let startAt = 0;
    for (;;) {
      const params = new URLSearchParams({ startAt: String(startAt), maxResults: String(maxResults) });
      if (startedAfterMs !== undefined) params.set('startedAfter', String(startedAfterMs));
      if (startedBeforeMs !== undefined) params.set('startedBefore', String(startedBeforeMs));
      const page = await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/worklog?${params}`);
      const batch = page.worklogs || [];
      worklogs.push(...batch);
      const total = typeof page.total === 'number' ? page.total : worklogs.length;
      if (batch.length === 0 || startAt + batch.length >= total) return worklogs;
      startAt += batch.length;
    }
  }

  /**
   * GET /rest/api/3/worklog/updated or /deleted. Site-wide, 1000 ids/page,
   * oldest to youngest; follow the nextPage URL until lastPage.
   * Returns [{ worklogId, updatedTime }] — epoch-ms updatedTime.
   */
  async function getChangedWorklogIds(kind, sinceMs) {
    if (kind !== 'updated' && kind !== 'deleted') {
      throw new Error(`unknown sweep kind: ${kind}`);
    }
    const values = [];
    let path = `/rest/api/3/worklog/${kind}?since=${sinceMs}`;
    for (let page = 0; page < MAX_SWEEP_PAGES; page += 1) {
      const res = await request(path);
      values.push(...(res.values || []));
      if (res.lastPage || !res.nextPage) return values;
      path = res.nextPage; // absolute URL per the API contract
    }
    throw new JiraApiError(`worklog/${kind} pagination did not converge within ${MAX_SWEEP_PAGES} pages`, 0);
  }

  /** POST /rest/api/3/worklog/list in chunks of 1000 ids. */
  async function getWorklogsByIds(ids) {
    const unique = [...new Set(ids.map((id) => Number(id)))];
    const all = [];
    for (let i = 0; i < unique.length; i += 1000) {
      const chunk = unique.slice(i, i + 1000);
      const worklogs = await request('/rest/api/3/worklog/list', { method: 'POST', body: { ids: chunk } });
      all.push(...(worklogs || []));
    }
    return all;
  }

  /** Exact instant window [start, end) of an IST calendar date, epoch ms. */
  function istDayWindowMs(dateStr) {
    return {
      startMs: istEpochMs(dateStr, 0, 0),
      endMs: istEpochMs(addDays(dateStr, 1), 0, 0),
    };
  }

  /** Map a raw Jira worklog + its issue to the normalized row shape. */
  function toRow(worklog, issue) {
    const fields = (issue && issue.fields) || {};
    const project = fields.project || {};
    return {
      worklogId: String(worklog.id),
      issueId: String(worklog.issueId || (issue && issue.id) || ''),
      issueKey: (issue && issue.key) || '',
      projectKey: project.key || '',
      projectName: project.name || '',
      summary: fields.summary || '',
      issueType: (fields.issuetype && fields.issuetype.name) || '',
      status: (fields.status && fields.status.name) || '',
      authorAccountId: worklog.author && worklog.author.accountId,
      startedIso: worklog.started,
      startedIstDate: istDateString(worklog.started),
      startedIstTime: istTimeString(worklog.started),
      timeSpentSeconds: worklog.timeSpentSeconds,
      commentText: adfDocToText(worklog.comment),
      updatedIso: worklog.updated,
      updatedMs: parseJiraTimestamp(worklog.updated).getTime(),
    };
  }

  function isMine(worklog) {
    return Boolean(accountId) && worklog.author && worklog.author.accountId === accountId;
  }

  /**
   * All of the user's own worklogs whose started instant falls on the IST
   * calendar date `dateStr`. Rows sorted by started instant, ties broken by
   * issue key then worklog id (Section 9.1 ordering input).
   */
  async function getMyWorklogsForDate(dateStr) {
    const issues = await searchIssuesWithWorklogs(dateStr, dateStr);
    const { startMs, endMs } = istDayWindowMs(dateStr);
    const rows = [];
    for (const issue of issues) {
      const worklogs = await getIssueWorklogs(issue.key, {
        startedAfterMs: startMs,
        startedBeforeMs: endMs - 1,
      });
      for (const worklog of worklogs) {
        if (!isMine(worklog)) continue; // other people's time is never included (6.3)
        const row = toRow(worklog, issue);
        if (row.startedIstDate !== dateStr) continue; // exact IST assignment
        rows.push(row);
      }
    }
    rows.sort((a, b) => {
      const t = parseJiraTimestamp(a.startedIso) - parseJiraTimestamp(b.startedIso);
      if (t !== 0) return t;
      if (a.issueKey !== b.issueKey) return a.issueKey < b.issueKey ? -1 : 1;
      return Number(a.worklogId) - Number(b.worklogId);
    });
    return rows;
  }

  return {
    request,
    searchJql,
    buildWorklogJql,
    searchIssuesWithWorklogs,
    getIssueWorklogs,
    getIssueComments,
    getIssueChangelog,
    getChangedWorklogIds,
    getWorklogsByIds,
    getMyWorklogsForDate,
    istDayWindowMs,
    toRow,
    isMine,
  };
}

module.exports = {
  createClient,
  JiraAuthError,
  JiraApiError,
  adfDocToText,
  addDays,
  DEFAULT_BACKOFF_MS,
};
