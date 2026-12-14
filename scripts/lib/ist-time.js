'use strict';
/**
 * Asia/Kolkata time helpers. All worklog date assignment happens here —
 * a worklog belongs to the calendar date of its `started` instant in IST
 * (Section 6.3). Pure functions, no dependencies, unit-tested.
 *
 * Node's ICU data covers Asia/Kolkata; IST has no DST, UTC+05:30 always.
 */

const TZ = 'Asia/Kolkata';

const dateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});

const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});

/**
 * Parse Jira timestamps like "2021-01-17T12:34:00.000+0000".
 * Node's Date.parse is not guaranteed to accept the colon-less offset on
 * every platform, so normalise to ISO "+00:00" form first.
 */
function parseJiraTimestamp(value) {
  if (value instanceof Date) return value;
  const normalised = String(value).replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const date = new Date(normalised);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Unparseable Jira timestamp: ${value}`);
  }
  return date;
}

/** "YYYY-MM-DD" calendar date of the instant in Asia/Kolkata. */
function istDateString(value) {
  return dateFmt.format(parseJiraTimestamp(value));
}

/** "HH:MM" 24-hour wall-clock time of the instant in Asia/Kolkata. */
function istTimeString(value) {
  return timeFmt.format(parseJiraTimestamp(value));
}

/** Epoch milliseconds for a given wall-clock time on an IST date, e.g.
 *  istEpochMs('2026-12-11', 14, 30) — used for widened server-side windows.
 *  IST is always UTC+05:30 (no DST), so arithmetic is exact. */
function istEpochMs(dateStr, hour, minute) {
  const utcMillis = Date.parse(`${dateStr}T00:00:00Z`);
  return utcMillis + (hour * 60 + minute) * 60000 - (5 * 60 + 30) * 60000;
}

module.exports = { TZ, parseJiraTimestamp, istDateString, istTimeString, istEpochMs };
