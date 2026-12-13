# Playwright worker — NOT YET BUILT (Phase 6)

Implementation is deliberately blocked until **Phase 0 passes** (Section 4):

1. Written confirmation that automated manual-time entry is permitted by
   Workstatus terms and by the employer/manager.
2. Annotated screenshots of the login and manual timesheet pages, so the
   placeholders in `config/workstatus-config.json` can be replaced with
   verified selectors.
3. Findings on entry approval, overlap with tracked time, back-dating limits,
   session lifetime and MFA.

If Phase 0 check 1 fails, the project falls back to **assisted entry**: the
n8n side still produces an approved, ready-to-type timesheet and the user
types it in manually — this worker is never built.

When Phase 6 starts, the layout follows Section 18.1:

```
src/
  server.js           HTTP endpoints, bearer-token check (Section 11.2)
  browser.js          persistent Chrome profile launch (Section 11.4)
  login-check.js      session detection (Section 11.3)
  preflight.js        read-before-write (Section 11.5)
  timesheet-entry.js  fill + save one entry at a time
  verification.js     read-back and day-total comparison
config/workstatus-config.json   URLs and verified selectors (placeholders now)
tests/
logs/                 local only, gitignored
screenshots/          local only, gitignored, 30-day retention
```

Non-negotiables for the implementation (Sections 11, 15):

- Operates only the normal Workstatus web UI. Never bypasses login, MFA or
  CAPTCHA; never calls private or undocumented endpoints.
- No screen-coordinate clicking. Missing selector → stop, screenshot, report.
- Bearer token required on every request; binds to localhost only.
- Reads existing entries before writing; read-back verification after each
  save; stops and asks the user on any conflict.
