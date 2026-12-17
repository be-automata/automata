# ADR-017: Only the platform Slack app is listed, and every scope needs a call site and a recorded reason

- **Status:** Proposed (2026-12-06). Implemented in the PR for #778; accepted at merge.
- **Date:** 2026-12-06
- **Context source:** `apps/www/src/lib/slack-app-manifest.ts:10-28` on `main` (`SLACK_BOT_SCOPES`; lines
  24-27 request `im:write` for later use), `deploy/slack-app-manifest.json`,
  `apps/www/src/lib/slack-app-manifest.test.ts` (drift test),
  `apps/www/src/server-lib/slack-config.ts` (an organization may run its own Slack app),
  `apps/www/src/app/api/auth/slack/callback/route.ts:67` (OAuth `state` accepted for 24 hours).
  No file under `apps/www/src` or `packages` calls `conversations.open`. Verified at `f02de3fd`.
- **Deciders:** operator (pending) + 2026-12-06 mission `msn_fe2d66f89d746e6833c63aaf`
- **Relates to:** ADR-012 (platform route is the trusted one), ADR-015, ADR-016,
  `docs/specs/slack-marketplace/spec.md` (R4, R5, OD-1..OD-3), `deploy/SLACK-APP.md`,
  `docs/runbooks/slack-marketplace-submission.md`.
- **Supersedes / superseded by:** none.

## Context

The Slack Marketplace guidelines and the security review (both read 2026-12-06) check that an app
requests the fewest scopes, that each has a stated use, and that none is requested for
functionality that does not exist yet. `channels:history`, `groups:history` and `mpim:history`
fall under enhanced review. A material change to a listed app, including its scopes, can trigger a
new review.

The scope list is already defined once and mirrored into the manifest by a test. Two things do
not meet the guidelines: `im:write` is requested so that adding it later would not force a
re-approval, and the reasons exist only as code comments.

Two Slack apps can reach this codebase: the platform app, and an organization's own app.

## Decision

1. **Only the platform app is submitted to the Marketplace.** An organization's own app is that
   organization's to configure and is never listed by us. It still gets the lifecycle handling,
   because both routes share one handler.
2. **A scope is in `SLACK_BOT_SCOPES` only while code calls an API method that needs it.**
   `im:write` is removed until the direct-message alert is built; it returns in the same change as
   its call site.
3. **Each scope has a recorded reason next to it**: a typed record
   `SLACK_BOT_SCOPE_REASONS` keyed by scope, holding the method called and what the product does
   with the result. A scope without a reason fails `tsc`. The user docs table and the listing copy
   are written from this record.
4. **A scope change is a listing change.** It follows
   `docs/runbooks/slack-marketplace-submission.md` (update the app from the manifest, resubmit if
   Slack requires it), not only a deploy.
5. **OAuth `state` is valid for 10 minutes.**
6. **No Marketplace direct-install URL in the first submission.** Install starts from the public
   landing page and requires a signed-in organization admin.

## Options considered

- **Keep `im:write` and build the alert before submitting.** Valid, and the operator may prefer
  it (spec OD-1). It delays submission by the size of that feature.
- **Reasons in a Markdown table only.** Rejected: nothing would fail when a scope is added
  without one.
- **A public direct-install endpoint that 302s to Slack.** Deferred: it is a new unauthenticated
  surface, and install today binds the workspace to the signed-in admin's organization, which an
  anonymous redirect cannot do.

## Consequences

Positive:

- The scope list, the manifest, the docs and the listing cannot drift apart silently.
- A smaller scope set is a shorter security review.

Negative / watch:

- Adding `im:write` back later makes every installed workspace re-approve the app.
- Not verified: whether _removing_ a scope forces installed workspaces to re-approve. Check
  Slack's documentation before shipping the removal.
- A 10-minute `state` fails an install that sits on Slack's consent screen for longer; the user
  starts again from Settings.

## Anti-deviation invariants

- No bot scope without a call site and a reason. (The user scopes for "Sign in with Slack",
  `openid`, `profile` and `email`, are outside this record; whether `email` is still needed is an
  open follow-up.)
- `deploy/slack-app-manifest.json` equals the generated manifest.
- No `admin.*`, `identity.*` or `search:read` scope is ever requested.

## Testing

Spec R4.1–R4.3 and R5.1–R5.2: the scope list equals the documented list; every scope has a
reason (compile-time and a unit test); the comparison of the user docs table to the record is
written with the docs in phase 4; the existing manifest drift test; a `state` older than 10 minutes is
rejected.
