# Pseudocode — Slack Marketplace readiness

Mission `msn_fe2d66f89d746e6833c63aaf`, task t5. Step-by-step logic for
`docs/specs/slack-marketplace/spec.md`, using the interfaces in `design.md`. Each block names the
acceptance criteria it satisfies; the table at the end lists every criterion.

> Sections 1–5 were amended in the code after review: events carry `event_time` and a late event
> keeps rows written after it; the refresh broadcast runs after the response; the failure log
> carries the database's reason. See "Amendments" in `design.md` and ADR-015 step 6. "P2" and
> "P3" below are the person-owned steps as numbered in the runbook and the spec.

## 1. `parseSlackLifecycleEvent(payload)` — pure

```
if payload is not an object, or payload.type != "event_callback"      → return null
teamId := payload.team_id;  if not a non-empty string                   → return null
appId  := payload.api_app_id if a string, else null
switch payload.event?.type
  "app_uninstalled":
      return { kind: "app_uninstalled", teamId, appId }
  "tokens_revoked":
      userSlackIds := strings in payload.event.tokens?.oauth, else []
      botSlackIds  := strings in payload.event.tokens?.bot,   else []
      return { kind: "tokens_revoked", teamId, appId, userSlackIds, botSlackIds }
  otherwise → return null
```

Anything that is not an array of strings becomes `[]`; the function never throws. (R2.3: shapes
per Slack's event reference, URLs in `design.md`.)

## 2. `applySlackLifecycleEvent({ db, event, route })`

```
row := getSlackInstallationForTeam(db, event.teamId)            // any app, may be null

if row is null:
    if route.kind == "organization"  → return ignored(no_installation_for_route)      // R1.5, R1.6
    // platform route, workspace never installed: linked accounts may still exist
    if event.kind == "app_uninstalled":
        r := purgeSlackWorkspace(db, event.teamId)
        return workspace_purged(r)                               // R1.2, R1.5 (0 rows = no change)
    if event.userSlackIds is empty   → return ignored(nothing_revoked)
    r := deleteSlackAccountsBySlackUserIds(db, event.teamId, event.userSlackIds)
    return accounts_removed(r)                                   // R2.2

installation := getSlackInstallationForRoute(db, event.teamId, route)
if installation is null              → return ignored(no_installation_for_route)      // R1.6
if event.appId != null and event.appId != installation.appId
                                     → return ignored(app_mismatch)

if event.kind == "app_uninstalled"
   or installation.botUserId in event.botSlackIds:
    r := purgeSlackWorkspace(db, event.teamId)
    return workspace_purged(r)                                   // R1.1, R1.2, R2.1

if event.userSlackIds is empty       → return ignored(nothing_revoked)
r := deleteSlackAccountsBySlackUserIds(db, event.teamId, event.userSlackIds)
return accounts_removed(r)                                       // R2.2
```

A database error propagates (the function has no try/catch). Every delete is filtered by
`event.teamId`, so another workspace's rows are out of reach (R1.4). A second delivery finds no
rows and returns `workspace_purged` with zero counts or `ignored` (R1.5).

Known edge, accepted: on the platform route, an `app_uninstalled` for a workspace with no
installation row removes every linked account in it, including one linked through an
organization's own app that has not been installed yet. That member links again.

## 3. `purgeSlackWorkspace({ db, teamId })`

```
in one transaction:
    set_config('statement_timeout', '2000ms', local)                                  // R3.3
    settings := DELETE FROM slack_settings     WHERE team_id = teamId RETURNING user_id
    accounts := DELETE FROM slack_account      WHERE team_id = teamId RETURNING user_id
                DELETE FROM slack_installation WHERE team_id = teamId
after commit:
    for each distinct user_id in accounts: publishBroadcastUserMessage({ slack: true })
    (a failed broadcast is logged and does not fail the call)
return { accounts: |accounts|, settings: |settings|, userIds }
```

## 4. `deleteSlackAccountsBySlackUserIds({ db, teamId, slackUserIds })`

```
if slackUserIds is empty → return { accounts: 0, userIds: [] }
in one transaction:
    set_config('statement_timeout', '2000ms', local)
    accounts := DELETE FROM slack_account
                WHERE team_id = teamId AND slack_user_id IN slackUserIds
                RETURNING user_id
    if accounts is not empty:
        DELETE FROM slack_settings
        WHERE team_id = teamId AND user_id IN accounts.user_id
after commit: broadcast { slack: true } to each user_id, as in §3
return { accounts: |accounts|, userIds }
```

## 5. `handleSlackRequest` — the new branch and the log changes

```
rawBody := await req.text()
if no signing secret                         → 401            (unchanged)
if !verifySlackSignature(...)                → 401            (unchanged; stale timestamp → 401)
payload := parse(rawBody)                                     (unchanged)
log("[slack webhook] received", summarizeSlackPayload(payload))                       // R6.1
if payload.type == "url_verification"        → 200 challenge  (unchanged)

lifecycle := parseSlackLifecycleEvent(payload)
if lifecycle != null:
    try:
        outcome := await applySlackLifecycleEvent({ db, event: lifecycle, route })    // R3.1
        log("[slack webhook] lifecycle", { kind, teamId, outcome })   // ids and counts only
        return 200
    catch error:
        log.error("[slack webhook] lifecycle failed", { kind, teamId, message })      // R3.2, R6.1
        return 500                                            // Slack redelivers

if payload.type == "block_actions":           (unchanged, except)
    retry_task_creation: log the action id, channel and ts — not retryData            // R6.1
if payload.event?.type == "app_mention":      (unchanged: waitUntil)                  // R3.4
return 200
```

`handleAppMentionEvent` (`handlers.ts:400`): replace `log("Received app mention", event)` with
`summarizeSlackPayload`-style fields. It already returns without posting when
`getSlackInstallationForRoute` is null (`handlers.ts:414-428`), which is what makes R1.3 hold once
the row is deleted.

## 6. `summarizeSlackPayload(payload)` — pure

```
return only:
    type          := payload.type
    eventType     := payload.event?.type
    teamId        := payload.team_id ?? payload.team?.id ?? payload.event?.team
    channel       := payload.event?.channel ?? payload.channel?.id
    ts            := payload.event?.ts ?? payload.message?.ts
    eventId       := payload.event_id
    actionId      := payload.actions?.[0]?.action_id
(each only when it is a string; never text, user, user names, tokens, or action.value)
```

## 7. Scopes (R4)

```
SLACK_BOT_SCOPES := current list minus "im:write"                                     // R4.1
SLACK_BOT_SCOPE_REASONS := { scope → { method, reason } }
        satisfies Record<SlackBotScope, …>     // a missing key is a tsc error        // R4.2

test "scopes are the documented list":
    expect(sorted(SLACK_BOT_SCOPES)) == sorted(the nine literals)                     // R4.1
test "docs table matches the record":
    rows := parse the scope table in slack-integration.mdx
    expect(rows as a map) == SLACK_BOT_SCOPE_REASONS                                  // R4.2
existing test: generated manifest == deploy/slack-app-manifest.json  (regenerate)     // R4.3
```

## 8. OAuth state (R5)

```
SLACK_OAUTH_STATE_MAX_AGE_MS := 10 * 60 * 1000
isSlackOAuthStateFresh(state, now):
    age := now - state.timestamp
    return 0 <= age + CLOCK_SKEW_MS and age <= SLACK_OAUTH_STATE_MAX_AGE_MS
           // CLOCK_SKEW_MS = 60_000: a state minted "in the future" beyond that is rejected

callback/route.ts:
    decoded := decodeSlackOAuthState(...)            null → fail("invalid_state")
    if decoded.userId != session user                → fail("invalid_state")   (unchanged) // R5.2
    if !isSlackOAuthStateFresh(decoded, Date.now())  → fail("invalid_state")               // R5.1
    … org membership and isRequestedSlackTeam checks unchanged                             // R5.2
```

## 9. Pages and documents (R7–R10) — content, and the check that reads it

```
privacy/page.tsx (R7):
    add section "Slack" with five headed parts:
        what we collect   — workspace id and name, Slack user id, bot and user tokens,
                            the text of threads the app is mentioned in
        how we use it     — to start the task that was asked for and reply in the thread
        how long          — <retention, from P2>; deleted when the app is removed
        your choices      — unlink in Settings; remove the app; request access or deletion
                            at <contact, from P3>
        AI                — processed by <model provider>; never used to train models
    render test: each heading present; contact link href == the constant from P3;
                 company name and canonical URL == the constants from P3              // R7.1–R7.3

slack/page.tsx (R8):
    static page, no auth: overview · how it works (≥1 screenshot) · "Add to Slack" →
    /settings/integrations?integration=slack · after install · /privacy link ·
    support contact · AI-inaccuracy notice
    e2e, signed out: GET /slack == 200; each part found by test id                    // R8.1, R8.2
    review against DESIGN.md                                                          // R8.3

slack-integration.mdx (R9):
    replace the product name; add the scope table (written from §7's record);
    add "Uninstalling" (what is deleted, and that task history stays)
    check: grep -c Terragon == 0; the §7 docs-table test                              // R9.1
    release notes entry; RELEASE_NOTES_VERSION 18 → 19                                // R9.2

runbook (R10): written in task t4; review that P1–P9 each name an action            // R10.1
```

R7.3 and the landing page footer cannot be finished until the person answers P3 (legal entity,
domain, contact).

## Coverage

| Criterion | Block  | Criterion | Block  | Criterion | Block  |
| :-------- | :----- | :-------- | :----- | :-------- | :----- |
| R1.1      | §2, §3 | R2.3      | §1     | R5.2      | §8     |
| R1.2      | §2, §3 | R3.1      | §5     | R6.1      | §5, §6 |
| R1.3      | §5     | R3.2      | §5     | R7.1–R7.3 | §9     |
| R1.4      | §2, §3 | R3.3      | §3, §4 | R8.1–R8.3 | §9     |
| R1.5      | §2     | R3.4      | §5     | R9.1–R9.2 | §9     |
| R1.6      | §2     | R4.1–R4.3 | §7     | R10.1     | §9     |
| R2.1      | §2     | R5.1      | §8     |           |        |
| R2.2      | §2, §4 |           |        |           |        |
