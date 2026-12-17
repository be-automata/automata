# ADR-016: The Slack lifecycle purge runs before the acknowledgement, so Slack's redelivery is the retry

- **Status:** Proposed (2026-12-06). Implemented in the PR for #778; accepted at merge.
- **Date:** 2026-12-06
- **Context source:** `apps/www/src/lib/wait-until.ts:15-23` (`waitUntil` is fire-and-forget:
  Next's `after()`, or a bare promise with a logged rejection),
  `apps/www/src/app/api/webhooks/slack/handle-request.ts:116-126` on `main` (mentions run under
  `waitUntil`), `packages/shared/src/model/self-heal-tx.ts:58` (the existing transaction-local
  timeout pattern). Verified at `f02de3fd`.
- **Deciders:** operator (pending) + 2026-12-06 mission `msn_fe2d66f89d746e6833c63aaf`
- **Relates to:** ADR-015 (what is deleted), `docs/specs/slack-marketplace/spec.md` (R3, amended
  by this decision), `docs/designs/slack-marketplace/design.md` (AD-2).
- **Supersedes / superseded by:** none.

## Context

Slack expects an HTTP 200 within three seconds and redelivers an event that was not acknowledged.
The webhook therefore answers mentions at once and does the work under `waitUntil`.

`waitUntil` gives no delivery guarantee. If the work fails after the 200, nothing retries it. For
a mention that costs one missed task, which the user sees. For an uninstall it would leave tokens
in the database with nobody aware, past the 14-business-day deletion limit ADR-015 exists to meet.

The purge is small: one transaction with three deletes keyed by `team_id`.

## Decision

**The lifecycle branch awaits the purge, then answers.**

1. Success, or "nothing to do", returns 200.
2. A database failure returns a 5xx, so Slack redelivers; the handler is idempotent (ADR-015), so
   a redelivery after a partial outage simply succeeds.
3. The transaction sets a 2-second transaction-local `statement_timeout` through the existing
   bounded-transaction helper in `self-heal-tx.ts` (exported as `withBoundedTx`). The cap is per
   statement: a purge is a few statements, so its worst case is a few seconds, not two. Measured
   against a local Postgres it is 3–8 ms.
4. The acknowledgement waits for the deletes only. Telling the affected members' open pages to
   refresh is one network call per member and runs after the response.
5. Only `app_uninstalled` and `tokens_revoked` take this path. Mentions and button clicks keep
   answering immediately.

## Options considered

- **`waitUntil`, like mentions.** Rejected: a lost purge is silent and has no retry.
- **A Hatchet job.** The right home for durable background work, and the direction the
  `waitUntil` doc comment points to. Rejected here as more machinery than three deletes need; it
  would also add a www→engine dependency to a compliance path. Revisit if the purge grows (for
  example, if Slack-sourced threads must be deleted, ADR-015 step 4).
- **`waitUntil` plus a periodic reconcile.** Rejected as the primary mechanism: it makes the
  common case eventually-consistent to save milliseconds on an event that happens once per
  workspace.

## Consequences

Positive:

- At-least-once processing without new infrastructure.
- Mention latency is unchanged: the new branch is taken only by lifecycle events.

Negative / watch:

- **Accepted risk:** Slack redelivers three times: almost immediately, after 1 minute and
  after 5 minutes (Events API reference, read 2026-12-14). A database outage longer than that loses the event. Backstop, not
  built: a periodic `auth.test` reconcile that purges installations whose token is dead.
- A slow database makes Slack see a late or failed acknowledgement for lifecycle events. Slack
  temporarily disables an app's event subscriptions when more than 95% of deliveries fail within
  60 minutes (apps under 1,000 events an hour are exempt). No alert on a failed lifecycle event
  is built; the `[slack webhook] lifecycle failed` log line is the only signal.
- Not verified: that a transaction-local timeout behaves the same on the driver www uses in
  production.

## Anti-deviation invariants

- A lifecycle event is never acknowledged with 200 before its deletes committed.
- No call to Slack and no call to another service happens inside the purge transaction.
- The mention path never waits on lifecycle work.

## Testing

Spec R3.1–R3.4: 200 only after commit; a throwing `db` yields a 5xx and a clean log; the timeout
is set inside the transaction; the mention p95 benchmark before and after.
