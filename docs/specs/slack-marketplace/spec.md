# Spec — Slack Marketplace readiness for the platform Slack app

Mission `msn_fe2d66f89d746e6833c63aaf`, task t2. No tracker issue exists yet; file one per phase
below before implementing (the phases are sized as issues).

## Why

We want to list the platform Slack app ("Automata") on the Slack Marketplace. Listing means
accepting the
[Slack Marketplace Agreement](https://docs.slack.dev/slack-marketplace/marketplace-terms-conditions/slack-marketplace-agreement/).
The agreement is legal text (last modified 2016-07-11); the rules an app must meet are in the
documents it incorporates or leads to:

| Id  | Source                                                                                                                                    | Read       |
| :-- | :---------------------------------------------------------------------------------------------------------------------------------------- | :--------- |
| MA  | Marketplace Agreement (URL above)                                                                                                         | 2026-12-06 |
| DP  | [Developer Policy](https://docs.slack.dev/developer-policy), effective 2024-12-10                                                         | 2026-12-06 |
| MG  | [Marketplace app guidelines and requirements](https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements) | 2026-12-06 |
| SR  | [Slack App Security Review](https://docs.slack.dev/slack-marketplace/marketplace-terms-conditions/slack-security-review)                  | 2026-12-06 |

The pages were read through a summarising fetch. Re-read the exact wording of a rule before
quoting it in listing copy or legal text. The Slack API Terms of Service were not read.

## Ground truth (verified at `3cad7265`; the Slack paths are identical on `origin/main` `f02de3fd`)

Already met, reuse as is:

- Request signing: HMAC v0, five-minute replay window, `timingSafeEqual`, fail closed without a
  secret (`apps/www/src/app/api/webhooks/slack/verify.ts:1-45`, `handle-request.ts:27-52`).
- OAuth `state`: AES-GCM encrypted, bound to the signed-in user, the org and the requested
  workspace (`apps/www/src/lib/slack-oauth-state.ts`, `api/auth/slack/callback/route.ts:58-84,123,206`).
- Tokens encrypted at rest: `slack_installation.bot_access_token_encrypted`
  (`packages/shared/src/db/schema.ts:919`), `slack_account.access_token_encrypted` (`:954`).
- One scope definition feeds the install URL and `deploy/slack-app-manifest.json`, with a drift
  test (`apps/www/src/lib/slack-app-manifest.ts:10-35`, `slack-app-manifest.test.ts`).
- After install the callback redirects to `/settings/integrations?…status=success&code=app_installed`
  (`callback/route.ts:155`).
- ADR-012 (accepted): the platform-app route is the trusted one. ADR-011 (proposed, not built):
  Slack tokens move to a Nango vault later.

Gaps:

- G1. `app_uninstalled` and `tokens_revoked` are subscribed (`slack-app-manifest.ts:31-35`) but
  `handle-request.ts` handles only `url_verification`, `block_actions` and `app_mention`.
  `is_active` is only ever set `true` (`callback/route.ts:146`); no code deletes a
  `slack_installation` row.
- G2. No purge of Slack data after uninstall. Rows keyed by workspace: `slack_installation`,
  `slack_account`, `slack_settings` (`schema.ts:905-996`).
- G3. `im:write` is requested for later use (`slack-app-manifest.ts:24-27`); no code calls
  `conversations.open`.
- G4. `channels:history`, `groups:history`, `mpim:history` fall under enhanced review; no written
  per-scope usage reason exists outside code comments.
- G5. OAuth `state` is accepted for 24 hours (`callback/route.ts:67`).
- G6. Slack message content is logged: the whole mention event (`handlers.ts:400`) and the retry
  payload with the message text (`handle-request.ts:90-93`).
- G7. Privacy page (`apps/www/src/app/(no-sidebar)/privacy/page.tsx`) is titled "Terragon Labs",
  lists only "Slack user ID", gives `support@terragonlabs.com`, and has no Slack retention period,
  no Slack deletion-request method, no LLM-training statement and no LLM disclosure.
- G8. No public Slack landing page (`apps/www/src/app/(no-sidebar)` holds only `page.tsx`, `auth`,
  `invited`, `privacy`, `terms`).
- G9. User docs say "@Terragon on Slack" (`apps/docs/content/docs/integrations/slack-integration.mdx:11`)
  and have no uninstall or data-deletion section.

## Scope

In: the platform Slack app, its webhook and OAuth routes, its manifest, the privacy page, a public
Slack landing page, the user docs, a submission runbook.

Out: listing an organization's own Slack app (`/api/webhooks/slack/[organizationId]`; it still gets
the lifecycle handling because both routes share `handleSlackRequest`), token rotation and the
Nango migration (ADR-011), Enterprise Grid org-wide deploy, a Marketplace direct-install URL (OD-3).

## Requirements and acceptance criteria

Each criterion names how it is checked. "Unit" means a vitest test under `apps/www` or
`packages/shared`.

### R1 — Uninstall removes the workspace's credentials and data (DP: delete within 14 business days; MG: token handling) — closes G1, G2

1. A signed `event_callback` with `event.type = "app_uninstalled"` and `team_id = T` leaves no
   `slack_installation` row with a usable bot token for `T`. _Unit, model test against Postgres._
2. The same event removes every `slack_account` and `slack_settings` row whose `team_id = T`.
   _Unit._
3. After it, an `app_mention` for `T` posts nothing to Slack and creates no thread. _Unit, with the
   Slack client mocked._
4. Rows of another workspace `U` are unchanged. _Unit._
5. The same event delivered twice, or for a workspace with no installation, returns 200 and
   changes nothing. _Unit._
6. On the organization route, an event for a workspace bound to a different organization changes
   nothing. _Unit._
7. (OD-5) Within 14 business days of the uninstall, the Slack message text stored in every task
   started from a mention in that workspace is erased; the task, its results and its pull-request
   link remain. _Unit, model test; not built yet. Design first: a task's source metadata holds the
   workspace domain, not its id (`packages/shared/src/db/types.ts:114-120`). Tracked in #779; not
   part of the #778 PR._

### R2 — Token revocation is honoured (DP: tokens are Data) — closes G1

1. `tokens_revoked` whose `event.tokens.bot` is non-empty has the same effect on `team_id` as
   R1.1 and R1.3. _Unit._
2. `tokens_revoked` whose `event.tokens.oauth` lists Slack user ids removes exactly those users'
   `slack_account` rows in that workspace, and no others. _Unit._
3. Confirm the two payload shapes against Slack's event reference and record the URL in the test
   file before writing the tests. _Review._

### R3 — A purge is never lost, and mentions are not slowed (Slack: answer within 3 seconds)

Amended by the design (`docs/designs/slack-marketplace/design.md`, AD-2): the purge runs before
the acknowledgement so that a failure makes Slack redeliver the event.

1. The handler returns 200 only after the purge committed. _Unit._
2. A purge that throws yields a 5xx (so Slack retries) and logs no token or message text; the
   redelivered event then succeeds. _Unit._
3. A purge is one transaction in which every statement is capped at 2 seconds. _Unit: the cap is
   passed to the bounded-transaction helper (`slack-purge-timeout.test.ts`)._
4. p95 in-process acknowledgement time for `app_mention` is within 5% or 1 microsecond of the
   baseline measured before the change, whichever is larger. _Benchmark, task t8: +0.0004 ms._

### R4 — Scopes are least privilege and each has a usage reason (DP, MG, SR) — closes G3, G4

1. `SLACK_BOT_SCOPES` contains no scope without a call site: `im:write` is removed (OD-1). _Unit:
   the scope list equals the documented list._
2. A scope-reason table exists (one row per scope: the API method called and what the product does
   with the result), and a test fails when a scope has no row or a row has no scope. _Unit._
3. `deploy/slack-app-manifest.json` equals the generated manifest. _Existing drift test._

### R5 — OAuth state is short-lived (MG: `state` prevents forgery) — closes G5

1. A `state` older than 10 minutes (OD-2) is rejected with `invalid_state`. _Unit._
2. A `state` for another user, or for another workspace than the one Slack returned, is still
   rejected. _Existing tests stay green._

### R6 — Slack content and secrets stay out of logs (DP: Data handling; MG: never log tokens) — closes G6

1. Handling an `app_mention`, a `retry_task_creation` action, `app_uninstalled` and
   `tokens_revoked` writes no log line containing the message text, a token, or an email. _Unit:
   console spy with a marker string in the payload._

### R7 — Privacy policy covers Slack data (DP, MG) — closes G7

1. The privacy page states, for Slack: what is collected (workspace id and name, Slack user id,
   bot and user tokens, the text of messages in a thread the app is mentioned in), what it is used
   for, how long it is kept, that it is deleted on uninstall, and how to request access or
   deletion by email or web form. _Unit: render test asserts each section heading and the contact
   link; wording approved by the person (P2)._
2. It states that Slack data is not used to train models, and names the model provider. _Same
   render test._
3. The company name, canonical URL and contact address on the page match the listing (OD-4).
   _Render test._

### R8 — A public Slack landing page exists (MG) — closes G8

1. `GET /slack` signed out returns 200. _E2E, `apps/www/e2e/specs`._
2. The page has: an overview, how it works in Slack with at least one screenshot, an install path
   (Add to Slack, which leads to sign-in and then the install), what happens after install, a link
   to `/privacy`, a support contact, and a notice that AI output can be inaccurate. _E2E asserts
   each by role or test id._
3. Following DESIGN.md. _Review._

### R9 — User docs and release notes match the product (MG: consistent listing) — closes G9

1. `slack-integration.mdx` uses the listed app name throughout, lists the scopes with their
   reasons, and has a section on uninstalling and what is deleted. _Review, plus `grep -c Terragon`
   on the file returns 0._
2. A release-notes entry is added and `RELEASE_NOTES_VERSION` (`apps/www/src/lib/constants.ts:2`,
   now 18) is incremented by 1. _Review._

### R10 — The submission steps are written down

1. `docs/runbooks/slack-marketplace-submission.md` lists every person-owned row below with the
   exact action, and the security-review inputs SR asks for (contact, test accounts per role, a
   seeded test workspace, a click-by-click use case). _Review._

### Gates for every phase

`pnpm turbo tsc-check lint format-check`, the `@terragon/www` and `@terragon/shared` suites,
`pnpm audit --prod --audit-level critical`; and, if `schema.ts` changes,
`node deploy/lint-migrations.ts` plus the schema-drift job. A schema change ships its migration
before the deploy (AGENTS.md).

## Person-owned (not code; none of these can be met by a test)

Numbered as in `docs/runbooks/slack-marketplace-submission.md`. The runbook is the current list: it
marks P3 decided and adds P10 (#779 ships before submitting).

- P1. Accept the Marketplace Agreement and the API Terms (MA).
- P2. Approve the privacy-policy wording, the retention period and the reading in OD-5 (R7).
- P3. Decide the legal entity, domain and support address shown on the privacy page, landing page
  and listing (OD-4).
- P4. Listing copy and assets: short description of 10 words or fewer, long description with the
  AI notice and per-scope reasons, icon, 1600×1000 screenshots, optional video (MG).
- P5. Support: a public contact that needs no account, answered within 2 business days (MA §6, MG).
- P6. Security & Compliance answers: model, retention, tenancy, residency (MG).
- P7. Usage floor: MG says an app with fewer than 10 active workspaces and fewer than 20 monthly
  active users is unsuitable. Check current numbers before submitting.
- P8. Security review inputs: a contact, a seeded test workspace, one login per role, a
  click-by-click use case (SR).
- P9. Update the app at api.slack.com from the new manifest and submit.

## Decisions (resolved 2026-12-15 by the owner and tech lead)

Record: the open-decisions walk of 2026-12-14/15. "auto" means the researched recommendation was
adopted because the owner delegated the choice for that run.

- OD-1 — RESOLVED (auto): remove `im:write` now. Slack's guidelines reject scopes for future
  features, and nothing calls `conversations.open`. Adding it back later sends every workspace
  through OAuth again.
- OD-2 — RESOLVED (auto): a `state` is valid for 10 minutes, the default of Slack's own OAuth
  library.
- OD-3 — RESOLVED (auto): no Marketplace direct-install URL in the first submission. Slack makes it
  optional.
- OD-4 — RESOLVED: the Terragon brand is being replaced. The privacy page, landing page and listing
  read the company name, domain and support address from one place; the values are filled in when
  the new brand is final, and the app is submitted only after that. Was: undecided.
  Values set 2026-12-15: Automata, https://www.beautomata.com, support@beautomata.com
  (`apps/www/src/lib/legal-entity.ts`). That site does not serve the app, so the pages set no
  canonical URL; the listing uses the app host's `/privacy` and `/slack`.
- OD-5 — RESOLVED: on uninstall, a task started from a Slack mention is kept, and the Slack text
  copied into it is erased within 14 business days. Was: keep the tasks untouched. Adds R1.7.
  The erasure is tracked in #779 and is not part of the #778 PR.
- OD-6 — RESOLVED (auto): uninstall deletes the rows (ADR-015).
- The benchmark criterion R3.4 carries a tolerance (auto). Slack's usage floor is not met yet
  (P7): it gates submission, not the code.

## Phases (one issue each, in this order)

1. Lifecycle events and purge: R1, R2, R3, R6.
2. Scopes and OAuth state: R4, R5.
3. Privacy page and landing page: R7, R8.
4. Docs, release notes, runbook: R9, R10.

## Risks

- Removing a scope changes the manifest; confirm in Slack's docs whether existing installs must
  re-approve on a scope removal before shipping phase 2.
- A purge keyed by `team_id` alone could hit the wrong tenant if a workspace were ever bound to
  two organizations; `team_id` is unique today (`schema.ts:911`), and R1.6 guards the org route.
- Privacy and listing text are legal statements; code must not assert something the product does
  not do (for example a retention period nothing enforces).
