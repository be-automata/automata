# ADR-015: A Slack uninstall or token revocation deletes the workspace's rows, through the route fence

- **Status:** Proposed (2026-12-06). Implemented in the PR for #778; accepted at merge.
- **Date:** 2026-12-06
- **Context source:** preparing the platform Slack app for the Slack Marketplace.
  `apps/www/src/lib/slack-app-manifest.ts:31-35` (subscribes `app_uninstalled`, `tokens_revoked`),
  `apps/www/src/app/api/webhooks/slack/handle-request.ts:69-127` (handles only
  `url_verification`, `block_actions`, `app_mention`),
  `apps/www/src/app/api/auth/slack/callback/route.ts:146` (the only write of `is_active`, always
  `true`), `packages/shared/src/db/schema.ts:946-1037` (`slack_installation`, `slack_account`,
  `slack_settings`), `apps/www/src/app/api/webhooks/slack/route-fence.ts:33-60`
  (`getSlackInstallationForRoute`). The paths were verified at `f02de3fd`.
- **Deciders:** owner and tech lead (decisions of 2026-12-15) + 2026-12-06 mission `msn_fe2d66f89d746e6833c63aaf`
- **Relates to:** ADR-012 (what a signature proves per route; this ADR reuses its fence),
  ADR-011 (token storage moves to Nango later; the delete functions here are the seam it
  replaces), ADR-016 (when the delete runs), `docs/specs/slack-marketplace/spec.md` (R1, R2),
  `docs/designs/slack-marketplace/design.md` (AD-1, AD-3, AD-4, AD-5).
- **Supersedes / superseded by:** none.

## Context

Slack's [Developer Policy](https://docs.slack.dev/developer-policy) (effective 2024-12-10, read
2026-12-06) requires an app to delete all data associated with a workspace within 14 business
days of the app being removed, and counts tokens as that data. The Marketplace guidelines require
tokens to be stored securely and removed when no longer valid.

Today the app subscribes to both lifecycle events and ignores them. After an uninstall the
encrypted bot token, every linked member's encrypted user token and their Slack settings stay in
the database indefinitely. `slack_installation.is_active` exists but nothing sets it to `false`
and no code reads it except the admin table's badge.

The two events (confirmed against Slack's event reference on 2026-12-06):

- `app_uninstalled`: an `event_callback` with `team_id` and `api_app_id`; the inner event has only
  `type`.
- `tokens_revoked`: the same wrapper; `event.tokens.oauth` and `event.tokens.bot` are arrays of
  **user ids** whose tokens were revoked, not token strings.
- Slack does not order the two. Either may arrive first, or alone.

## Decision

**On a verified lifecycle event, delete the rows; do not flag them.**

1. `app_uninstalled`, or `tokens_revoked` whose `tokens.bot` names the installation's
   `bot_user_id`: in one transaction delete the workspace's `slack_settings`, `slack_account` and
   `slack_installation` rows (`purgeSlackWorkspace`).
2. `tokens_revoked` whose `tokens.oauth` lists Slack user ids: delete those users'
   `slack_account` rows in that workspace and their `slack_settings` for it
   (`deleteSlackAccountsBySlackUserIds`). The installation stays.
3. **Every lookup goes through `getSlackInstallationForRoute`.** No installation for the route
   that signed the request means no action. An `api_app_id` that differs from the installation's
   `app_id` also means no action. One exception, on the **platform route only**: when the
   workspace has no `slack_installation` row at all, the event still deletes its `slack_account`
   and `slack_settings` rows. Members link their Slack account before an admin installs the app
   (`upsertSlackInstallation` requires the account, `packages/shared/src/model/slack.ts:182-186`),
   so a workspace can hold user tokens and no installation, and the platform app's signature is
   Slack's own word. On the organization route, no fenced installation always means no action.
4. Tasks started from a mention keep the copied text for now. The owner decided on 2026-12-15
   that the text is to be erased within 14 business days of an uninstall, and that work is #779
   (design first), because the text is also held in stored session files, forks and redos. Until
   #779 ships, the privacy page does not promise the erasure and the app is not submitted.
5. These two model functions are the only code that deletes Slack rows on Slack's say-so.
6. **A late event does not undo what happened after it** (added after review, 2026-12-06). Slack
   redelivers a failed event minutes later, and the payload carries `event_time`. An uninstall
   (or bot-token revocation) older than the installation's `updated_at` is ignored as
   `stale_event`: the workspace was reinstalled since. A purge or a user-token revocation deletes
   only links written at or before the event (`writtenBefore` / `linkedBefore`), so a member who
   linked again keeps the new link. A user-token revocation is judged per link, never by the
   installation's age. The margin is 5 seconds and errs toward deleting; an event with no
   `event_time` deletes.

## Options considered

- **Deactivate: `is_active = false`, keep the row.** Rejected. The policy asks for deletion; the
  token column is `NOT NULL`, so emptying it needs a migration; and a flag protects only the code
  paths that remember to check it, and none does today.
- **Delete on a schedule (a sweep that calls `auth.test`).** Rejected as the primary mechanism:
  it deletes late and costs one Slack call per installation per run. Kept as a possible backstop
  (ADR-016, accepted risk).
- **Also delete Slack-sourced threads in this change.** Deferred to #779 (decided 2026-12-15 to
  erase, design first). Not a one-line change:
  `source_metadata` for a `slack-mention` thread holds `workspaceDomain`, `channel` and
  `messageTs` (`packages/shared/src/db/types.ts:114-120`), not the workspace id.

## Consequences

Positive:

- No token, linked account or Slack setting outlives the installation. Tasks started from Slack
  keep the copied text and names until #779. No schema change, no migration.
- A reinstall recreates the installation through the existing upsert; because the row is gone,
  the workspace is free to be bound to a different organization.
- A replay of an event already applied finds no rows and changes nothing. A late or
  out-of-order event is handled by step 6, not by construction: the first implementation
  assumed it was, and review found two cases where a late event deleted a fresh link.

Negative / watch:

- **Accepted edge (roborev, 2026-12-15):** when a workspace's one installation row belongs to an
  organization's own Slack app, a platform-signed event for that workspace is ignored
  (`no_installation_for_route`). A member's link issued through the platform app there, whose
  token Slack then revokes, keeps its row with a dead token. Deleting it on the platform's word
  could instead remove a link the organization's app issued, because `slack_account` does not
  record the issuing app. The fix is that column, not a wider delete; it is out of scope here.
- **Accepted edge (security review, 2026-12-06):** `slack_account` has no column for which Slack
  app issued the link. On the platform route, an `app_uninstalled` for a workspace with no
  installation row deletes every linked account in that workspace, which could include one
  linked through an organization's own app before that app was installed. It needs a genuine
  platform-signed event, the effect is a lost link, and the member links again.
- The admin table's Active/Inactive badge always reads Active. Follow-up: drop `is_active` in a
  `migrate:contract` file.
- Nothing records that a workspace uninstalled except one log line (workspace id and row counts).
- A member's default repository and model for that workspace are lost on uninstall and must be
  set again after a reinstall.

## Anti-deviation invariants

- A lifecycle event never deletes rows of a workspace other than the one the route fence returned.
- On the organization route, a payload's `team_id` is never trusted without the fence (ADR-012:
  the org's admin holds that app's signing secret).
- No lifecycle code path logs a token, a message text or an email address.
- No code path reads a Slack token for a workspace after its purge committed.

## Testing

Spec R1.1–R1.6 and R2.1–R2.2: model tests against Postgres with two workspaces and two
organizations; a webhook test that a mention after uninstall posts nothing; the same event twice;
an organization-route event naming another organization's workspace. Erasing the Slack
text held in tasks has no test here; it belongs to #779.
