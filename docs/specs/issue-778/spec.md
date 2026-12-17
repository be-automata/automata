# Spec — issue #778: Slack Marketplace readiness

Ticket: be-automata/automata#778. The ticket is the contract; its 20 acceptance criteria are not
restated here (`gh issue view 778 --repo be-automata/automata`). This file adds what the ticket
could not hold: what already exists in the worktree, the ground truth for what is left, and the
phases.

Decisions taken with the owner on 2026-12-15, in addition to the ticket's D1–D10:

- The identity values are confirmed: `Automata`, `https://www.beautomata.com`,
  `support@beautomata.com` (`apps/www/src/lib/legal-entity.ts`). Criterion 17 is met by them.
- **Criterion 7 is split out to #779** (erase Slack message text from tasks after an uninstall,
  design first). A first design was validated on 2026-12-15 and rejected: the text is also in R2
  session files, forks and redos, and a safe erasure needs more than this ticket can carry. This
  PR therefore **withholds the erasure promise** from the privacy page and the docs (criterion
  15's own guard), references #778 without closing it, and defers criterion 7 as blocked on #779.
- The `/slack` page keeps "We answer within 2 business days".
- Gates are CI's commands. The repo has no coverage command; no coverage gate runs.

## State of the worktree (branch `feat/slack-marketplace-readiness`, base `origin/main` `f02de3fd`)

Uncommitted, written before this run. An independent validation on 2026-12-15 opened the files
and judged criteria 1–6, 8, 9, 12, 13, 14, 17, 18 and 19 met. Do not rebuild them.

| Criteria  | Where                                                                                                                                                                                |
| :-------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–6, 8–10 | `apps/www/src/app/api/webhooks/slack/lifecycle.ts`, `handle-request.ts`, `packages/shared/src/model/slack.ts`, `packages/shared/src/model/self-heal-tx.ts`                           |
| 11        | `apps/www/src/app/api/webhooks/slack/log.ts`, `handle-request.ts`, `handlers.ts` — incomplete, see G1                                                                                |
| 12–14     | `apps/www/src/lib/slack-app-manifest.ts`, `deploy/slack-app-manifest.json`, `apps/www/src/lib/slack-oauth-state.ts`, `apps/www/src/app/api/auth/slack/callback/route.ts`             |
| 15–17     | `apps/www/src/lib/legal-entity.ts`, `apps/www/src/app/(no-sidebar)/privacy/page.tsx`, `apps/www/src/app/(no-sidebar)/slack/page.tsx`, `Footer.tsx` — 15 and 16 incomplete, see G2–G4 |
| 18–19     | `apps/docs/content/docs/integrations/slack-integration.mdx`, `release-notes.mdx`, `apps/www/src/lib/constants.ts` — wording, see G2                                                  |
| 20        | `docs/runbooks/slack-marketplace-submission.md`, `docs/adr/ADR-015/016/017`, `docs/adr/README.md` — ADR-015 stale, see G5                                                            |

Criterion 10's timing half was measured on 2026-12-06 against `main`'s `handle-request.ts`
(p95 0.0137–0.0143 ms before, 0.0141–0.0147 ms after, four runs of 10,000); nothing in the
acknowledgement path changed since.

## Ground truth for what is left (verified in the worktree at write time)

- **G1. A mention's text still reaches the log, in two places.**
  `apps/www/src/server-lib/generate-thread-name.ts:16` logs the whole first message, and `:59`
  logs the whole error object (an AI SDK call error carries the request body, which holds the
  prompt). `apps/www/src/server-lib/new-thread-shared.ts:400` calls it for every new task. The
  existing log test in `handlers.test.ts` mocks `newThreadInternal`, so it cannot see either
  line. No test file exists for `generate-thread-name.ts`.
- **G2. The pages promise an erasure that does not exist.** `privacy/page.tsx:253-258`,
  `slack-integration.mdx:70-71`; `privacy/page.test.tsx:41` asserts the sentence. No code erases
  task text (`grep -rn "slackTextErasure\|eraseSlack" apps packages` is empty). Until #779, the
  true statement is: a task keeps the copied message and thread text until the member deletes
  the task or asks for deletion.
- **G3. The privacy page misstates who receives the text.** `privacy/page.tsx:226-229` names
  "Anthropic (Claude) by default, or OpenAI or Amp". Every new task's first message is also sent
  to OpenAI for naming (`generate-thread-name.ts:52-53`), and Gemini models can be selected
  (`packages/agent/src/types.ts:11-12`).
- **G4. The `/slack` page.** Its install link goes to `/settings/integrations`
  (`slack/page.tsx:10,46`), and a signed-out visitor is redirected to `/` with no return path
  (`apps/www/src/lib/auth-server.ts:202-206`; no login route takes a return URL), while the page
  says "You sign in … first, then approve the app" (`:53`). The example thread is a `bg-card`
  bordered figure (`:65`), and `DESIGN.md:185` says "Don't use cards". The page renders its own
  `<main>` (`:32`) inside the layout's `<main>` (`apps/www/src/app/(no-sidebar)/layout.tsx`).
  The e2e spec `apps/www/e2e/specs/slack-landing.e2e.ts` has never been run.
- **G5. ADR-015 is stale.** It says tasks are kept untouched as a settled reading, cites lines
  at `3cad7265`, and does not mention #779. Its status stays Proposed until the merge.

## Phases (each at most 5 files)

1. **Log.**
   - `apps/www/src/server-lib/generate-thread-name.ts`: remove the `:16` log; at `:59` log only
     a description of the error (its message and code), never the error object.
   - `apps/www/src/server-lib/generate-thread-name.test.ts` (new): a message carrying a marker
     string; the model call mocked once to succeed and once to reject with an error whose
     properties hold the marker; console captured and rendered with `util.inspect`; no log line
     contains the marker. The test fails on the current file.
2. **Words.**
   - `apps/www/src/app/(no-sidebar)/privacy/page.tsx`: replace the erasure sentence with the
     true statement in G2; fix the provider paragraph per G3 (OpenAI for task titles; Anthropic,
     OpenAI, Google or Amp for the task, depending on the model selected).
   - `apps/www/src/app/(no-sidebar)/privacy/page.test.tsx`: assert the new sentences, and assert
     the page does **not** contain "erased" while no erasure code exists.
   - `apps/docs/content/docs/integrations/slack-integration.mdx`: the same correction in
     "Uninstalling and your data".
   - `docs/adr/ADR-015-slack-uninstall-deletes-workspace-data.md`: step 4 says tasks keep the
     text for now and that #779 owns the erasure; line references re-pinned to `f02de3fd`.
   - `docs/runbooks/slack-marketplace-submission.md`: #779 added as a blocker to submitting; the
     identity row marked decided.
3. **Slack page.**
   - `apps/www/src/app/(no-sidebar)/slack/page.tsx`: wording for the install step that is true
     when signed out (sign in, then Settings → Integrations → Install Slack App); the example
     thread as a register (one bordered list, rows divided by a soft line), not a card; no
     nested `<main>`.
   - `apps/www/src/app/(no-sidebar)/slack/page.test.tsx`: updated assertions.
   - `apps/docs/content/docs/resources/release-notes.mdx`: the December 15 entry must not
     mention erasing task text.
   - `docs/specs/slack-marketplace/spec.md`: OD-5 and R1.7 point to #779.

## Gates (from the worktree root, each exit 0)

```
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @terragon/docs exec fumadocs-mdx
pnpm turbo tsc-check
pnpm turbo lint
pnpm exec prettier --config .prettierrc --no-editorconfig --check <every changed file>
pnpm --filter @terragon/shared exec vitest run --no-file-parallelism
pnpm --filter @terragon/www exec vitest run --no-file-parallelism
```

Two gates are judged by CI, not locally, each for a reason outside the change:

- `pnpm turbo format-check` fails on this machine across untouched files, because the package
  scripts pick up a home `~/.editorconfig`; the scoped prettier line above replaces it locally.
- `pnpm --filter @terragon/daemon exec vitest run` has four failures in `runtime.test.ts` here
  (a slow, noisy login shell under an empty environment); the daemon package is untouched.

The `shared` and `www` suites need Docker.

## UAT (after merge and deploy; not verifiable before the PR)

Install the platform app in a test Slack workspace, link an account, mention the app, then remove
the app in Slack: the workspace disappears from Admin → Slack installations, the member's link is
gone from Settings → Integrations, and a second mention gets no reply.

## Validator fix cycle 1 (applied)

First verdict BLOCK (the criterion 7 design; split to #779). Second verdict PASS_WITH_WARNINGS on
this spec. Applied, and binding on the phases above:

- **The true sentence about a task's Slack text** (replaces G2's): "A task created from a Slack
  mention keeps the message and thread text after the app is removed. The member who started it
  can delete the task, which removes it and its messages from Automata; a task they forked or
  redid from it keeps its own copy until it is deleted too. To have every copy deleted, including
  stored agent session files, email <support address>." Deleting a task cascades to its chats
  and checkpoint rows (`packages/shared/src/model/threads.ts:1561-1597`,
  `packages/shared/src/db/schema.ts:559-561,1469`) but not to the R2 objects or to forks and
  redos (`schema.ts:473-476`).
- **Phase 2 also fixes** `privacy/page.tsx:268-269` ("which deletes the data above" becomes "which
  deletes its tokens, linked accounts and Slack settings"), the runbook's stale line 22 and its
  lines 28-30 (an emailed deletion request means deleting the task, its forks and redos, and its
  R2 session objects), and ADR-015's status line and step 4.
- **Provider wording:** "the provider of the model selected for the task (Anthropic by default)"
  plus "OpenAI, to generate the task's title". The page test asserts phrases absent today: the
  task-title sentence and the new task-text sentence, and that "erased" is absent.
- **Phase 3 assertions that fail before the change:** the rendered `/slack` page has no `bg-card`
  and no `<main`; the install sentence contains "Settings → Integrations"; the old "then approve
  the app in Slack" wording is gone. `data-testid="slack-screenshot"` stays (the e2e spec reads
  it). `apps/www/src/lib/slack-app-manifest.test.ts` gains: the Slack docs do not contain
  "erased".
- **Gates:** the e2e job (`pnpm --filter @terragon/www e2e`, CI job `e2e`) is CI-judged; the
  `slack-landing.e2e.ts` spec has never run.
- **Criterion 10:** the timing is re-measured in this run, not carried from 2026-12-06.
- The ticket's definition of done (criteria 1 to 20) cannot be met by this PR: it references #778
  and does not close it.
- **`/slack` is deliberately not in `sitemap.ts`.** The sitemap's base URL is still
  `https://www.terragonlabs.com` (`apps/www/src/app/sitemap.ts:4`), a host being retired; an entry
  there would publish the page on the wrong host. It is added when the sitemap moves to the app
  host.
