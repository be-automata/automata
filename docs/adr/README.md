# Architecture Decision Records

Durable records of load-bearing decisions. An ADR outlives any working session and is the first
place a coding agent or reviewer should look before changing a security- or composability-critical
seam — the **Anti-deviation invariants** section of each ADR states what must not regress.

| ADR                                                                | Decision                                                                                      | Status                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [ADR-001](ADR-001-tenant-scoping-enforcement.md)                   | Tenant scoping enforcement — the daemon token is org-scoped                                   | Accepted                                                                                |
| [ADR-002](ADR-002-per-org-execution-plane.md)                      | Per-org execution plane + credential-placement rules                                          | Accepted                                                                                |
| [ADR-003](ADR-003-execution-plane-www-dispatch-seam.md)            | The www→Hatchet dispatch seam                                                                 | Accepted                                                                                |
| [ADR-004](ADR-004-review-lane-emit-only-credential-fence.md)       | The review lane is emit-only with a structural credential fence                               | Accepted                                                                                |
| [ADR-005](ADR-005-monotone-permission-and-posture-floors.md)       | Permission/posture controls are monotone floors — tighten-only                                | Accepted                                                                                |
| [ADR-006](ADR-006-shape-not-kind-agent-agnostic-harness.md)        | Planes receive resolved shapes, not credential kinds; agent-agnostic harness                  | Accepted                                                                                |
| [ADR-007](ADR-007-supersession-authority-and-box-budget.md)        | Supersession authority (engine-only) + the one-agent box budget                               | Accepted (Stage B1 + B2 live-proven; memory ceiling shipped #204; counting budget #205) |
| [ADR-008](ADR-008-tracker-effects-emit-only.md)                    | Tracker effects are emit-only; the tracker token stays on the control plane                   | Accepted                                                                                |
| [ADR-009](ADR-009-non-verdict-is-never-a-review.md)                | A non-verdict is never a review; the bot's silence is a conversation notice                   | Accepted                                                                                |
| [ADR-010](ADR-010-audit-self-heal-single-writer.md)                | Audit self-healing: the agent emits findings, the control plane is the only issue writer      | Accepted (part 1: audit to issues)                                                      |
| [ADR-011](ADR-011-nango-oauth-vault-behind-credential-broker.md)   | Nango is the OAuth vault behind the credential broker; only the control plane calls it        | Accepted 2026-11-18, with Amendment 1                                                   |
| [ADR-012](ADR-012-slack-decision-trusted-approver.md)              | Which source is trusted to say who approved a knowledge decision made in Slack                | Accepted                                                                                |
| [ADR-013](ADR-013-image-per-run-execution.md)                      | Image-per-run execution: every agent run is a fresh container from one pinned batteries image | Accepted                                                                                |
| [ADR-014](ADR-014-third-party-execution-compute.md)                | Third-party execution compute under our account, gated by one profile resolver                | Accepted; Amendment 1 Proposed                                                          |
| [ADR-015](ADR-015-slack-uninstall-deletes-workspace-data.md)       | A Slack uninstall or token revocation deletes the workspace's rows, through the route fence   | Proposed                                                                                |
| [ADR-016](ADR-016-slack-lifecycle-purge-before-acknowledgement.md) | The Slack lifecycle purge runs before the acknowledgement; Slack's redelivery is the retry    | Proposed                                                                                |
| [ADR-017](ADR-017-slack-marketplace-listing-scope-and-scopes.md)   | Only the platform Slack app is listed; every scope needs a call site and a recorded reason    | Proposed                                                                                |

**Note:** [`../uat/adr-036-effect-intent.md`](../uat/adr-036-effect-intent.md) documents the
effect-intent / emit-only wire format under `docs/uat/` (separate numbering); ADR-004 references it
as the mechanism behind the review write path.

## Forward-looking (RFCs, tracked as GitHub issues — not yet Accepted ADRs)

These are proposed directions still under design; they become ADRs when accepted and implemented.

- **#84** — Roles as first-class actor (identity + permission floor + credential-gated model).
- **#85** — Host batteries + in-sandbox orchestration (thin skills over a guaranteed capability host).
- **#83** — Sub-event trigger granularity + mirror-intake fold (extends ADR-005 to per-sub-event).
- **#153** — v1 thread-chat model (multi-harness agents on one PR; premium capability, undecided).

## Writing a new ADR

Match the house format (see ADR-003/004): a title; a metadata block (**Status**, **Date**,
**Context source** with `file:line` anchors, **Deciders**, **Relates to**, **Supersedes**); then
**Context**, **Decision**, **Options considered**, **Consequences** (positive / negative-watch), and
**Testing**. For a security- or composability-critical decision, add an **Anti-deviation invariants**
section stating what must always hold. Keep the facts inline and anchored — an ADR must be
self-contained once the authoring session is gone.
