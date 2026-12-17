# Slack Marketplace — running, changing and submitting the platform Slack app

For the operator of the platform Slack app. Creating the app and its secrets is
`deploy/SLACK-APP.md`; this page covers what the Marketplace adds. Decisions: ADR-015 (uninstall
deletes data), ADR-016 (purge before acknowledgement), ADR-017 (listing scope and scopes). Spec:
`docs/specs/slack-marketplace/spec.md`.

> **State on 2026-12-15:** the ADRs are Proposed until the PR for #778 merges. Phases 1 to 4 of
> the spec are implemented in that PR, not yet merged or deployed. Erasing Slack text from tasks
> is #779 (design first) and blocks submission: do not submit before it ships.

## Running it

**A workspace uninstalls the app.** Slack sends `app_uninstalled` and
`tokens_revoked`; the webhook deletes that workspace's `slack_installation`, `slack_account` and
`slack_settings` rows before it answers. To confirm, look for the log line
`[slack webhook] lifecycle` with the workspace id and row counts, or check the workspace is gone
from Admin → Slack installations.

**A lifecycle event failed.** The webhook answered 5xx and Slack redelivers. The
log line `[slack webhook] lifecycle failed` gives the database's reason and error code. Fix the
cause; Slack's next redelivery then succeeds on its own. If Slack has stopped redelivering, ask a
workspace admin to install and remove the app again, which sends a new event.

**Someone asks for their Slack data to be deleted.** The Developer Policy gives 14 business days.
A member unlinks their own account in Settings → Integrations. For a whole workspace, have a
workspace admin remove the app in Slack, which triggers the purge. An emailed request for the
text of Slack-started tasks means: delete the member's Slack-started tasks, any task forked or
redone from them, and those tasks' stored session files in R2, within 14 business days (ADR-015,
step 4; the automatic erasure is #779). Find the tasks by `thread.source_type = 'slack-mention'`
and the member's `user_id`, their forks by `parent_thread_id`, and the session files by the
`r2_key` values in `claude_session_checkpoints` for those tasks. Reply to the request within 2
business days. This does not reach copies already sent to a model provider.

**Slack reports a suspected compromise, or we find one.** Regenerate the signing secret and client
secret at api.slack.com, update the worker secrets (`deploy/SLACK-APP.md`, step 5), deploy www,
and notify affected users and Slack (Developer Policy: breach notification is immediate).

## Changing it

1. **Scopes.** Add a scope only in the change that adds the API call needing it, with its entry in
   `SLACK_BOT_SCOPE_REASONS` in `apps/www/src/lib/slack-app-manifest.ts`. Run
   the manifest test; it rewrites nothing, it fails until `deploy/slack-app-manifest.json` matches.
2. **Update the app** at api.slack.com from the new manifest. Every added scope makes each
   installed workspace re-approve. Before applying a manifest that **removes** a scope (the
   first one removes `im:write`), confirm in Slack's documentation or with a test workspace what
   it does to workspaces already installed: Slack's pages say existing tokens keep their scopes
   and do not say more.
3. **Tell Slack.** A listed app must be resubmitted when its scopes, its behaviour or its
   disclosures change; a material change can trigger a new security review.
4. **Update the words.** The scope table in
   `apps/docs/content/docs/integrations/slack-integration.mdx`, the privacy page if the data
   collected changes, and the listing's long description.

## Submitting it (person-owned; none of this is code)

| #   | Step                                                                                                                                             | Source                |
| :-- | :----------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------- |
| P1  | Accept the Marketplace Agreement and the Slack API Terms of Service                                                                              | Agreement             |
| P2  | Approve the privacy-policy wording, the Slack data retention period, and the statement that Slack-started tasks keep their text until #779 ships | Developer Policy      |
| P3  | Decided 2026-12-15: Automata, https://www.beautomata.com, support@beautomata.com (confirm the mailbox exists)                                    | Guidelines            |
| P4  | Listing: short description (10 words or fewer), long description with the AI notice and per-scope reasons, icon, 1600×1000 screenshots           | Guidelines            |
| P5  | Support: a public contact that needs no account, answered within 2 business days                                                                 | Agreement §6          |
| P6  | Security & Compliance answers: the LLM model, data retention and use, tenancy, residency; state that Slack data is not used to train models      | Guidelines            |
| P7  | Check the usage floor: the guidelines call an app with fewer than 10 active workspaces and fewer than 20 monthly active users unsuitable         | Guidelines            |
| P8  | Security review inputs: a contact (email and phone), a seeded test workspace, one test login per role, a click-by-click use case                 | Security Review       |
| P9  | Update the app from `deploy/slack-app-manifest.json`, run the smoke test in `deploy/SLACK-APP.md`, submit                                        | `deploy/SLACK-APP.md` |
| P10 | #779 (erase Slack text from tasks after an uninstall) has shipped; it blocks P9                                                                  | Owner, 2026-12-15     |

Before P9, every code requirement in the spec (R1–R10, except R1.7, which is #779) is green on
`main` and deployed.

Sources, read 2026-12-06 and again on 2026-12-14 through a summarising fetch; re-read the exact wording before quoting it:
the [Marketplace Agreement](https://docs.slack.dev/slack-marketplace/marketplace-terms-conditions/slack-marketplace-agreement/),
the [Developer Policy](https://docs.slack.dev/developer-policy),
the [Marketplace guidelines](https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements),
the [Security Review](https://docs.slack.dev/slack-marketplace/marketplace-terms-conditions/slack-security-review).
