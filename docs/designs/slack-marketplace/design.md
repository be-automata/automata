# Design — Slack Marketplace readiness

Mission `msn_fe2d66f89d746e6833c63aaf`, task t3. Implements
`docs/specs/slack-marketplace/spec.md` (R1–R10). Verified against `3cad7265`.

The design adds one new module (lifecycle), two model functions, and small edits to five existing
files. It needs **no schema change and no migration**.

## Modules

| Module                                                             | New / changed | Responsibility                                                                                    | Spec       |
| :----------------------------------------------------------------- | :------------ | :------------------------------------------------------------------------------------------------ | :--------- |
| `apps/www/src/app/api/webhooks/slack/lifecycle.ts`                 | new           | Parse `app_uninstalled` / `tokens_revoked`; apply them through the route fence                    | R1, R2, R3 |
| `packages/shared/src/model/slack.ts`                               | changed       | `purgeSlackWorkspace`, `deleteSlackAccountsBySlackUserIds`: the only code that deletes Slack rows | R1, R2     |
| `apps/www/src/app/api/webhooks/slack/handle-request.ts`            | changed       | One branch that awaits the lifecycle handler before acknowledging; stop logging payload content   | R3, R6     |
| `apps/www/src/app/api/webhooks/slack/handlers.ts`                  | changed       | Log a summary of the mention, not the event                                                       | R6         |
| `apps/www/src/app/api/webhooks/slack/log.ts`                       | new           | `summarizeSlackPayload`: the fields that may be logged                                            | R6         |
| `apps/www/src/lib/slack-app-manifest.ts`                           | changed       | Drop `im:write`; add `SLACK_BOT_SCOPE_REASONS`                                                    | R4         |
| `apps/www/src/lib/slack-oauth-state.ts` + `callback/route.ts`      | changed       | `SLACK_OAUTH_STATE_MAX_AGE_MS`, `isSlackOAuthStateFresh`                                          | R5         |
| `apps/www/src/app/(no-sidebar)/privacy/page.tsx`                   | changed       | Slack data section                                                                                | R7         |
| `apps/www/src/app/(no-sidebar)/slack/page.tsx`                     | new           | Public landing page, built from `components/landing` sections                                     | R8         |
| `apps/docs/…/slack-integration.mdx`, release notes, `constants.ts` | changed       | Name, scope reasons, uninstall section, version bump                                              | R9         |
| `docs/runbooks/slack-marketplace-submission.md`                    | new           | Person-owned steps                                                                                | R10        |

Reused unchanged: `verify.ts` (signature), `route-fence.ts` (`getSlackInstallationForRoute`,
`SlackRequestRoute`), `slack-config.ts`, the manifest drift test.

## Interfaces

```ts
// apps/www/src/app/api/webhooks/slack/lifecycle.ts
export type SlackLifecycleEvent =
  | { kind: "app_uninstalled"; teamId: string; appId: string | null }
  | {
      kind: "tokens_revoked";
      teamId: string;
      appId: string | null;
      /** Slack user ids whose user tokens were revoked. */
      userSlackIds: string[];
      /** Bot user ids whose bot token was revoked. */
      botSlackIds: string[];
    };

/** The lifecycle event in a verified payload, or null for any other payload. Pure. */
export function parseSlackLifecycleEvent(
  payload: unknown,
): SlackLifecycleEvent | null;

export type SlackLifecycleOutcome =
  | {
      action: "ignored";
      reason: "no_installation_for_route" | "app_mismatch" | "nothing_revoked";
    }
  | { action: "workspace_purged"; accounts: number; settings: number }
  | { action: "accounts_removed"; accounts: number };

/** Throws when the database fails; the caller turns that into a 5xx. */
export async function applySlackLifecycleEvent(args: {
  db: DB;
  event: SlackLifecycleEvent;
  route: SlackRequestRoute;
}): Promise<SlackLifecycleOutcome>;
```

```ts
// packages/shared/src/model/slack.ts
/** One transaction: slack_settings, slack_account, slack_installation where team_id = teamId. */
export async function purgeSlackWorkspace(args: {
  db: DB;
  teamId: string;
}): Promise<{ accounts: number; settings: number; userIds: string[] }>;

/** One transaction: the listed Slack users' slack_account rows in the workspace, and their slack_settings. */
export async function deleteSlackAccountsBySlackUserIds(args: {
  db: DB;
  teamId: string;
  slackUserIds: string[];
}): Promise<{ accounts: number; userIds: string[] }>;
```

Both set a 2-second transaction-local `statement_timeout` the way
`packages/shared/src/model/self-heal-tx.ts:58` already does (`set_config(…, true)`) and, after commit, publish the existing
`{ slack: true }` user broadcast for each affected `userId` so an open Settings page refreshes.

```ts
// apps/www/src/lib/slack-app-manifest.ts
export type SlackBotScope = (typeof SLACK_BOT_SCOPES)[number];
export const SLACK_BOT_SCOPE_REASONS = { … } satisfies Record<
  SlackBotScope,
  { method: string; reason: string }
>;

// apps/www/src/lib/slack-oauth-state.ts
export const SLACK_OAUTH_STATE_MAX_AGE_MS = 10 * 60 * 1000;
export function isSlackOAuthStateFresh(state: Pick<SlackOAuthState, "timestamp">, now: number): boolean;

// apps/www/src/app/api/webhooks/slack/log.ts
/** type, event type, team, channel, ts, event_id, action_id — never text, user names or tokens. */
export function summarizeSlackPayload(payload: unknown): Record<string, string | undefined>;
```

## Data flow: a lifecycle event

```
Slack ──POST──▶ route.ts | [organizationId]/route.ts        (resolves the signing secret, names the route)
                 │
                 ▼
          handleSlackRequest
                 │ 1. verifySlackSignature            fail → 401
                 │ 2. parse body
                 │ 3. parseSlackLifecycleEvent(payload)
                 │        null → existing branches (url_verification, block_actions, app_mention), unchanged
                 ▼
          applySlackLifecycleEvent
                 │ 4. getSlackInstallationForRoute(teamId, route)     null → ignored
                 │ 5. event.appId set and ≠ installation.appId       → ignored
                 │ 6. app_uninstalled, or tokens_revoked naming installation.botUserId
                 │        → purgeSlackWorkspace(teamId)
                 │    else tokens_revoked with userSlackIds
                 │        → deleteSlackAccountsBySlackUserIds(teamId, userSlackIds)
                 ▼
          log { outcome, teamId, counts }  →  200
          (a throw in 4–6 → log the error message only → 500, Slack redelivers)
```

Payload shapes, confirmed on 2026-12-06 against
<https://docs.slack.dev/reference/events/tokens_revoked> and
<https://docs.slack.dev/reference/events/app_uninstalled>: both are `event_callback` wrappers
carrying `team_id` and `api_app_id`; `app_uninstalled`'s inner event has only `type`;
`tokens_revoked` has `event.tokens.oauth` and `event.tokens.bot`, arrays of **user ids**, not
tokens. Slack states the two events are not ordered, so each must be safe alone and after the
other.

## Decisions

- **AD-1. Uninstall deletes the rows; it does not deactivate them** (spec OD-6). The Developer
  Policy asks for deletion, a deleted row cannot be read by a code path that forgets to check a
  flag (none checks `is_active` today), and the token column is `NOT NULL`, so "deactivate and
  empty the token" would need a migration. A reinstall recreates the row through the existing
  upsert. Consequence: the workspace's org binding is released, and the admin table's
  Active/Inactive badge always reads Active. Follow-up, not in scope: drop `is_active` in a
  `migrate:contract` file.
- **AD-2. The purge runs before the acknowledgement, not under `waitUntil`** (amends spec R3).
  `waitUntil` is fire-and-forget (`apps/www/src/lib/wait-until.ts`): a failed purge would be lost
  with nothing to retry it, and the data would silently outlive the 14-business-day limit.
  Awaiting it makes Slack's own redelivery the retry. The work is one transaction of three
  deletes by an indexed or small-table key, capped at 2 seconds, and only lifecycle events take
  this path, so mention latency is unchanged. Alternative rejected: a Hatchet job, which is the
  right home for durable work but is more machinery than three deletes need.
  Accepted risk: Slack retries a few times over minutes; an outage longer than that loses the
  event. Follow-up: a periodic `auth.test` reconcile that purges installations whose token is
  dead.
- **AD-3. Every lifecycle lookup goes through `getSlackInstallationForRoute`.** On the
  organization route the signer is the org's own admin, so `team_id` is theirs to forge (ADR-012).
  The fence returns an installation only when it belongs to the app that signed the request, so a
  forged event can purge only the forger's own workspace. No installation means no action, which
  also makes replays and out-of-order events no-ops. The `api_app_id` check is a second, cheap
  guard. Exception found while writing the pseudocode: on the platform route, a workspace with no
  installation row at all can still hold linked accounts (members link before an admin installs),
  so there the event deletes the accounts and settings; see `pseudocode.md` §2 and ADR-015 step 3.
- **AD-4. User-token revocation removes the `slack_account` row and that user's
  `slack_settings` for the workspace**, not the installation. A `tokens_revoked` that names the
  installation's bot user is treated as an uninstall.
- **AD-5 (superseded 2026-12-15: the text is to be erased, tracked in #779). Threads created
  from Slack mentions are not deleted** (spec OD-5, assumed default,
  pending the person's confirmation). If the answer changes, it is one more delete inside
  `purgeSlackWorkspace`, but not a trivial one: a `slack-mention` thread's `source_metadata`
  holds `workspaceDomain`, `channel` and `messageTs` (`packages/shared/src/db/types.ts:114-120`),
  not the workspace id, so the delete would key on the domain read from the workspace's
  `slack_account` rows, or need the team id added to the metadata first.
- **AD-6. Scope reasons live beside the scopes** as a typed record, so a scope without a reason
  fails `tsc`; the docs table and the listing copy are written from it, and a test compares the
  docs table to the record.
- **AD-7. Assumed defaults for the other open decisions:** remove `im:write` (OD-1), 10-minute
  state (OD-2), no direct-install URL (OD-3). OD-4 (legal entity and contact) blocks R7.3 and the
  landing page footer until the person answers.
- **AD-8. The landing page is a static route under `(no-sidebar)`.** `middleware.ts` matches only
  `/`, `/login`, `/invited`, so `/slack` is public without a middleware change; the e2e test in
  R8.1 proves it. Its install button links to `/settings/integrations?integration=slack`, which
  sends a signed-out visitor through sign-in first.
- **AD-9. Not adopted now: Nango (ADR-011).** It would own token storage and refresh, but it is
  proposed and unbuilt; the lifecycle module sits above storage (it calls two model functions), so
  the later move replaces those two functions and nothing else.

## Test seams

- `parseSlackLifecycleEvent` and `summarizeSlackPayload` are pure: table tests.
- `applySlackLifecycleEvent` takes `db` and `route`: tested against the throwaway Postgres with
  two workspaces and two organizations (R1.4, R1.6).
- `handleSlackRequest` is tested with a signed request and the model functions mocked to stay
  pending or to reject (R3.1, R3.2).
- Model functions: `packages/shared/src/model/slack.test.ts`.

## Amendments after implementation and review (2026-12-06)

The interfaces and the data-flow diagram above are the design as first written. The code differs
in these ways; ADR-015 step 6 and ADR-016 step 4 hold the reasoning.

- `SlackLifecycleEvent` carries `eventTime?` (Slack's `event_time`), and the outcome union has a
  fourth ignore reason, `stale_event`. An uninstall older than the installation is ignored; a
  purge takes `writtenBefore` and an account delete takes `linkedBefore`, so a late event keeps
  rows written after it.
- The model functions do not broadcast. `lifecycle.ts` sends the refresh after the response
  (`waitUntil`), so the acknowledgement waits for the deletes only.
- The transaction helper is imported as `withBoundedTx`, a neutral alias of `withSelfHealTx`.
- `log.ts` also exports `describeError`: the log gets the database's reason and code, not the
  query text or the error object.
- AD-8 and `pseudocode.md` §9 describe the install link as
  `/settings/integrations?integration=slack` with sign-in first. The page links to
  `/settings/integrations`, a signed-out visitor is redirected to the home page with no return
  path, and the text beside the link spells out the steps instead.
- AD-6's comparison of the user docs table to the scope-reasons record is written with the docs
  in phase 4; today the record is checked by `tsc` and one unit test.

## Not verified

- Whether removing a scope forces installed workspaces to re-approve.
- That a transaction-local timeout works on the driver www uses in production (Cloudflare
  Worker). `self-heal-tx.ts` proves the pattern in the shared package and 25 non-test call sites
  use `db.transaction`, but none was run from www here.
- How many times, and over what period, Slack redelivers a failed event.
