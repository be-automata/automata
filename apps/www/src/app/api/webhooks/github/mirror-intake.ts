import { db } from "@/lib/db";
import { newThreadInternal } from "@/server-lib/new-thread-internal";
import { getRepoInstallationId } from "@terragon/shared/github-app";
import { getRepoOrgAndMode } from "@terragon/shared/model/github-installation";
import { getOrganizationOwnerUserId } from "@terragon/shared/model/organizations";
import { DBUserMessage } from "@terragon/shared/db/db-message";
import { getRepoSkill } from "@terragon/shared/model/repo-skills";
import type { ThreadSourceMetadata } from "@terragon/shared";
import { getOctokitForApp, parseRepoFullName } from "@/lib/github";
import { effectiveShadow } from "@/lib/github-side-effects";
import { TimeoutError, withTimeout } from "@/lib/with-timeout";
import { TRACKER_SETUP_KEYS_TEXT } from "@/lib/tracker-env-keys";
import { buildRepoOverrideFetcher } from "@/server-lib/review/repo-skill-override";
import {
  renderSkillPlaceholders,
  resolveReviewSkill,
} from "@/server-lib/review/resolve-review-skill";
import { PR_MERGED_SKILL_NAME } from "@/server-lib/review/review-skill";
import { resolveBotLogin } from "@/server-lib/review/bot-login";
import {
  extractTicketKeys,
  type TicketKeyExtraction,
} from "@/server-lib/tracker/extract-ticket-keys";
import {
  mergeAuditMarker,
  renderNoTicketNotice,
  renderNoticeComment,
} from "@/server-lib/tracker/merge-audit";
import type { MarkerCommentResult } from "@/server-lib/tracker/execute-merge-audit";
import { createAuditCommentClient } from "@/server-lib/tracker/merge-audit-finish";
import { createTrackerClient } from "@/server-lib/tracker/tracker-client";
import {
  resolveTrackerConfig,
  type TrackerConfig,
} from "@/server-lib/tracker/tracker-config";
import {
  buildTrackerContextBlock,
  buildTriggerBlock,
  type MergedPrTrigger,
  trackerContextNotice,
} from "@/server-lib/tracker/tracker-context";
import { errorStatus } from "@/server-lib/task/github-errors";
import { describeTrackerError } from "@/server-lib/tracker/tracker-types";
import { runBranchRecords } from "@/server-lib/tracker/branch-record";
import { deferWebhookWork } from "./defer-webhook-work";
import { WebhookSkip } from "./webhook-skip";

/**
 * Mirror-intake (pilot). Prod orch-agents' WORKFLOW.md routes marketplace
 * events to skills UNCONDITIONALLY per repo; the chassis only routes PR/issue
 * events through opt-in user automations and mention events natively. This module
 * closes the gap for the event classes the chassis has no task-creation path for:
 *
 *   - pull_request.review_requested        -> "Review PR #N (review requested)"
 *   - pull_request.closed (merged=true)    -> "Post-merge follow-up for PR #N"
 *   - pull_request_review.changes_requested-> "Address changes requested on PR #N"
 *   - workflow_run (conclusion=failure)    -> "Fix CI: run '<name>' failed"
 *   - issues.labeled [bug|enhancement]     -> "Handle issue #N (labeled <label>)"
 *
 * (opened/synchronize/issues.opened are mirrored via seeded automations, not here,
 * to avoid double-firing — see deploy/PILOT-RUNBOOK.md.)
 *
 * The merged-PR class is the one exception to "the prompt is a fixed string":
 * when the repo has a live `github-pr-merged` skill, that skill body IS the
 * task (ADR-008 post-merge audit) — rendered here with the trigger and the
 * tickets the PR names, fetched by the control plane. A repo without the skill
 * keeps the fixed prompt, so onboarding is one `deploy/skill-push.ts` per repo.
 *
 * Each event produces one task in the bound org, attributed to the org owner (a
 * PR opening has no "commenter"), created SHADOW when the installation is in
 * shadow mode (row created + dashboard-visible, no boot, zero GitHub side
 * effects). Business rejections raise WebhookSkip so the route fast-acks 2xx
 * (WI-8) — GitHub must never retry an unbound/owner-less installation.
 */
export type MirrorIntent =
  | {
      kind: "pr-review-requested";
      prNumber: number;
      headBranch?: string | null;
      baseBranch?: string | null;
    }
  // Carries the PR fields the post-merge audit reads (ADR-008).
  | ({ kind: "pr-merged"; baseBranch?: string | null } & MergedPrTrigger)
  | {
      kind: "pr-changes-requested";
      prNumber: number;
      headBranch?: string | null;
      baseBranch?: string | null;
    }
  | {
      kind: "ci-failure";
      runName: string;
      runId: number;
      headBranch?: string | null;
    }
  | { kind: "issue-labeled"; issueNumber: number; label: string };

function describeIntent(
  intent: MirrorIntent,
  repoFullName: string,
): {
  prompt: string;
  githubPRNumber?: number;
  githubIssueNumber?: number;
  headBranch?: string | null;
  baseBranch?: string | null;
} {
  switch (intent.kind) {
    case "pr-review-requested":
      return {
        prompt: `Review requested on PR #${intent.prNumber} in ${repoFullName}. Perform a PR review (prod skill: github-ops).`,
        githubPRNumber: intent.prNumber,
        headBranch: intent.headBranch,
        baseBranch: intent.baseBranch,
      };
    case "pr-merged":
      return {
        prompt: `PR #${intent.prNumber} in ${repoFullName} was merged. Run the post-merge follow-up (no 'github-pr-merged' skill is configured for this repository).`,
        githubPRNumber: intent.prNumber,
        baseBranch: intent.baseBranch,
      };
    case "pr-changes-requested":
      return {
        prompt: `Changes were requested on PR #${intent.prNumber} in ${repoFullName}. Address the review and re-request (prod skill: github-ops).`,
        githubPRNumber: intent.prNumber,
        headBranch: intent.headBranch,
        baseBranch: intent.baseBranch,
      };
    case "ci-failure":
      return {
        prompt: `CI failed: workflow run '${intent.runName}' (run ${intent.runId}) in ${repoFullName} concluded in failure. Investigate and fix (prod skill: gh-fix-ci).`,
        headBranch: intent.headBranch,
      };
    case "issue-labeled":
      return {
        prompt: `Issue #${intent.issueNumber} in ${repoFullName} was labeled '${intent.label}'. Handle it (prod skill: github-ops).`,
        githubIssueNumber: intent.issueNumber,
      };
    default: {
      const _exhaustive: never = intent;
      throw new Error(
        `Unhandled mirror intent: ${JSON.stringify(_exhaustive)}`,
      );
    }
  }
}

type MergedPrIntent = Extract<MirrorIntent, { kind: "pr-merged" }>;

type MergedPrSkillResult =
  | {
      kind: "message";
      text: string;
      sourceMetadata: ThreadSourceMetadata;
    }
  // The PR delivers no ticket: the notice is on the PR, no thread is needed (#761).
  | {
      kind: "no_ticket";
      referencedCount: number;
      referencedKeys: string[];
      config: TrackerConfig;
      notice: MarkerCommentResult;
    };

/**
 * The post-merge audit message for a repo that has the `github-pr-merged`
 * skill, or null to fall back to the fixed prompt.
 *
 * Opt-in is a DB skill row, checked BEFORE the resolver: most repos have no
 * such skill, and the resolver logs a missing skill as an error and would
 * spend a GitHub contents request on the repo-file override for every merged
 * PR. A repo-file override therefore refines a pushed skill; it cannot enable
 * the lane by itself.
 */
async function buildMergedPrSkillMessage({
  organizationId,
  ownerUserId,
  repoFullName,
  intent,
  shadow,
  installationId,
}: {
  organizationId: string;
  ownerUserId: string;
  repoFullName: string;
  intent: MergedPrIntent;
  shadow: boolean;
  installationId?: number;
}): Promise<MergedPrSkillResult | null> {
  const configured = await getRepoSkill({
    db,
    organizationId,
    repoFullName,
    skillName: PR_MERGED_SKILL_NAME,
  });
  if (!configured) return null;

  // DECIDE before RENDER: whether the PR delivers a ticket needs only the PR's
  // own fields and the project list, so no agent run (and no skill) is needed.
  // An invalid skill (every version fails validation) therefore no longer
  // prevents the notice on a no-ticket PR.
  const decision = shadow
    ? null
    : await decideTrackerSafely({
        organizationId,
        ownerUserId,
        repoFullName,
        intent,
      });
  if (
    decision?.kind === "decided" &&
    decision.extraction.auditKeys.length === 0
  ) {
    const notice = await postNoTicketNoticeSafely({
      repoFullName,
      intent,
      installationId,
      referencedKeys: decision.extraction.referencedKeys,
      projects: decision.config.projects,
    });
    if (notice) {
      return {
        kind: "no_ticket",
        notice,
        referencedCount: decision.extraction.referencedKeys.length,
        referencedKeys: [...decision.extraction.referencedKeys],
        config: decision.config,
      };
    }
    // The notice was not posted, so the run falls back to a thread and the
    // finish posts it; branch records (#762 S1) hang off the posted notice.
    if (decision.extraction.referencedKeys.length > 1) {
      console.log("[mirror-intake] branch records skipped: notice not posted", {
        repoFullName,
        prNumber: intent.prNumber,
        skipped: "branch_records",
        reason: "notice_not_posted",
      });
    }
  }

  const resolved = await resolveReviewSkill({
    db,
    organizationId,
    repoFullName,
    skillName: PR_MERGED_SKILL_NAME,
    version: "latest",
    fetchRepoOverride: buildRepoOverrideFetcher({
      userId: ownerUserId,
      repoFullName,
      skillName: PR_MERGED_SKILL_NAME,
    }),
  });
  // Every version failed validation: the resolver already logged it loudly.
  if (!resolved) return null;

  const trackerBlock = shadow
    ? trackerContextNotice("Omitted: this installation is in shadow mode.")
    : await buildTrackerBlockSafely({ repoFullName, decision });

  return {
    kind: "message",
    text: [
      renderSkillPlaceholders(resolved.body, {
        repoFullName,
        baseBranch: intent.baseBranch ?? "the default branch",
      }),
      buildTriggerBlock(repoFullName, intent),
      trackerBlock,
    ].join("\n\n"),
    sourceMetadata: {
      type: "automation-skill",
      skillName: PR_MERGED_SKILL_NAME,
      contentSha: resolved.contentSha,
      source: resolved.source,
      ...(resolved.versionId ? { versionId: resolved.versionId } : {}),
    },
  };
}

/**
 * GitHub gives a webhook delivery ten seconds. A tracker that hangs must cost
 * the audit its context, never the delivery — a timed-out delivery is retried
 * and would create a second thread.
 */
const INTAKE_TRACKER_TIMEOUT_MS = 4_000;

/**
 * Posts the "no delivered ticket" notice on the PR, bounded by the intake
 * timeout. Returns "created" when written now, "kept_existing" when a bot
 * comment was already there (a redelivery); null on a failure or timeout, so
 * the caller creates the thread and the finish posts the notice instead.
 *
 * Not exactly-once: the write lists the comments and then creates, which is
 * not atomic, so two concurrent deliveries of the same merge can both create
 * a comment (same as the finish). GitHub does not retry a delivery on its own.
 */
async function postNoTicketNoticeSafely({
  repoFullName,
  intent,
  referencedKeys,
  projects,
  installationId,
}: {
  repoFullName: string;
  intent: MergedPrIntent;
  referencedKeys: readonly string[];
  projects: readonly string[];
  installationId?: number;
}): Promise<MarkerCommentResult | null> {
  try {
    const [owner, repo] = parseRepoFullName(repoFullName);
    // A write that loses the race may still reject later; withTimeout's race
    // keeps that rejection handled.
    return await withTimeout(
      (async () => {
        const octokit = await getOctokitForApp({
          owner,
          repo,
          ...(installationId === undefined ? {} : { installationId }),
        });
        return await createAuditCommentClient({
          octokit,
          owner,
          repo,
          prNumber: intent.prNumber,
          botLogin: resolveBotLogin(),
          since: intent.mergedAt ?? undefined,
        }).upsertMarkerComment(
          mergeAuditMarker(intent.prNumber),
          renderNoticeComment(
            intent.prNumber,
            renderNoTicketNotice({ referencedKeys, projects }),
          ),
          "create-only",
        );
      })(),
      INTAKE_TRACKER_TIMEOUT_MS,
    );
  } catch (error) {
    const status = errorStatus(error);
    console.warn("[mirror-intake] no-ticket notice not posted", {
      repoFullName,
      prNumber: intent.prNumber,
      error: describeTrackerError(error),
      ...(typeof status === "number" ? { status } : {}),
      timedOut: error instanceof TimeoutError,
    });
    return null;
  }
}

/** What the tracker config says about this PR, before any skill is rendered. */
type TrackerDecision =
  | { kind: "decided"; config: TrackerConfig; extraction: TicketKeyExtraction }
  | { kind: "no_config" }
  | { kind: "error" };

/** Resolves the tracker config and extracts the PR's ticket keys. Never throws. */
async function decideTrackerSafely({
  organizationId,
  ownerUserId,
  repoFullName,
  intent,
}: {
  organizationId: string;
  ownerUserId: string;
  repoFullName: string;
  intent: MergedPrIntent;
}): Promise<TrackerDecision> {
  try {
    const config = await resolveTrackerConfig({
      db,
      userId: ownerUserId,
      organizationId,
      repoFullName,
    });
    if (!config) return { kind: "no_config" };
    const extraction = extractTicketKeys({
      title: intent.title,
      body: intent.body,
      headBranch: intent.headBranch,
      projects: config.projects,
    });
    return { kind: "decided", config, extraction };
  } catch (error) {
    console.error("[mirror-intake] tracker context unavailable", {
      repoFullName,
      error: describeTrackerError(error),
    });
    return { kind: "error" };
  }
}

/**
 * A misconfigured or unreachable tracker must not lose the task: the thread is
 * still created and the finish executor reports the problem on the PR.
 */
async function buildTrackerBlockSafely({
  repoFullName,
  decision,
}: {
  repoFullName: string;
  decision: TrackerDecision | null;
}): Promise<string> {
  if (decision?.kind === "decided") {
    try {
      return await buildTrackerContextBlock({
        tracker: createTrackerClient(decision.config, {
          timeoutMs: INTAKE_TRACKER_TIMEOUT_MS,
        }),
        extraction: decision.extraction,
      });
    } catch (error) {
      console.error("[mirror-intake] tracker context unavailable", {
        repoFullName,
        error: describeTrackerError(error),
      });
    }
  }
  if (decision?.kind === "no_config") {
    return trackerContextNotice(
      `No tracker is configured for this repository. Set ${TRACKER_SETUP_KEYS_TEXT} on the organization environment or on this repository's environment.`,
    );
  }
  return trackerContextNotice("Tracker unavailable.");
}

/**
 * #762 S1: after the no-ticket notice, leave a branch record on each carried
 * ticket. Runs after the webhook reply; the Octokit is built inside the work.
 */
function scheduleBranchRecords({
  repoFullName,
  installationId,
  deliveryId,
  intent,
  config,
  referencedKeys,
  notice,
}: {
  repoFullName: string;
  installationId: number | undefined;
  deliveryId: string | undefined;
  intent: MergedPrIntent;
  config: TrackerConfig;
  referencedKeys: readonly string[];
  notice: MarkerCommentResult | null;
}): void {
  const { mergeCommitSha, htmlUrl, baseBranch } = intent;
  const missing =
    notice === null
      ? "notice_not_posted"
      : referencedKeys.length === 0
        ? "no_referenced_keys"
        : !mergeCommitSha
          ? "no_merge_sha"
          : !htmlUrl
            ? "no_pr_url"
            : !baseBranch
              ? "no_base_branch"
              : null;
  if (missing !== null || !mergeCommitSha || !htmlUrl || !baseBranch) {
    console.log("[mirror-intake] branch records skipped", {
      repoFullName,
      prNumber: intent.prNumber,
      skipped: "branch_records",
      reason: missing ?? "incomplete",
    });
    return;
  }
  const [owner, repo] = parseRepoFullName(repoFullName);
  deferWebhookWork({
    deliveryId,
    eventName: "pull_request.closed",
    label: "branch records",
    work: async () => {
      const octokit = await getOctokitForApp({
        owner,
        repo,
        ...(installationId === undefined ? {} : { installationId }),
      });
      const result = await runBranchRecords({
        referencedKeys,
        repoFullName,
        prNumber: intent.prNumber,
        prUrl: htmlUrl,
        baseBranch,
        mergeSha: mergeCommitSha,
        live: config.writes === "live",
        tracker: createTrackerClient(config, {
          timeoutMs: INTAKE_TRACKER_TIMEOUT_MS,
        }),
        comments: createAuditCommentClient({
          octokit,
          owner,
          repo,
          prNumber: intent.prNumber,
          botLogin: resolveBotLogin(),
          since: intent.mergedAt ?? undefined,
        }),
        logger: {
          warn: (message, meta) =>
            console.warn(`[mirror-intake] ${message}`, meta),
        },
      });
      console.log("[mirror-intake] branch records done", {
        repoFullName,
        prNumber: intent.prNumber,
        ...result,
      });
    },
  });
}

export async function createMirrorTask({
  repoFullName,
  installationId,
  accountLogin,
  intent,
  deliveryId,
}: {
  repoFullName: string;
  installationId: number | string | null | undefined;
  accountLogin?: string | null;
  intent: MirrorIntent;
  /** The webhook delivery id, for the deferred work's log line. */
  deliveryId?: string;
}): Promise<void> {
  // A repo-level webhook delivery carries no installation, so a repo wired that
  // way could never reach this lane. Resolve it from the App for a merged PR
  // only, and only to run a configured audit (see the skip below): every other
  // mirror row stays off for such deliveries, as it always was.
  //
  // A lookup failure other than "not installed" propagates on purpose: the
  // delivery then shows as failed in GitHub and can be redelivered. Turning an
  // outage into a skip would lose the audit for that merge without a trace.
  const viaRepoLookup =
    (installationId === null || installationId === undefined) &&
    intent.kind === "pr-merged";
  const [owner, repo] = repoFullName.split("/");
  const resolvedInstallationId =
    viaRepoLookup && owner && repo
      ? await getRepoInstallationId(owner, repo)
      : installationId;
  const { organizationId, mode } = await getRepoOrgAndMode({
    db,
    installationId: resolvedInstallationId,
    repoFullName,
  });
  if (!organizationId) {
    // WI-8: unbound installation is a business rejection, not an error. Fast-ack
    // 2xx with a log naming the id + account so an operator can bind it.
    throw new WebhookSkip(
      "unmapped_installation",
      `No org bound to installation for ${repoFullName}`,
      { installationId, accountLogin, repoFullName, intent: intent.kind },
    );
  }
  const ownerUserId = await getOrganizationOwnerUserId({
    db,
    organizationId,
  });
  if (!ownerUserId) {
    throw new WebhookSkip(
      "no_mapped_users",
      `Bound org ${organizationId} has no member to attribute the task to`,
      { installationId, accountLogin, repoFullName, organizationId },
    );
  }

  const { prompt, githubPRNumber, githubIssueNumber, headBranch, baseBranch } =
    describeIntent(intent, repoFullName);

  // Narrow once: a missing or non-numeric id means "let the App resolve it".
  const numericInstallationId = Number(resolvedInstallationId ?? Number.NaN);
  const appInstallationId = Number.isNaN(numericInstallationId)
    ? undefined
    : numericInstallationId;

  // Per-installation mode, folded with the deployment-level side-effects switch.
  const shadow = effectiveShadow(mode);

  const skillMessage =
    intent.kind === "pr-merged"
      ? await buildMergedPrSkillMessage({
          organizationId,
          ownerUserId,
          repoFullName,
          intent,
          shadow,
          installationId: appInstallationId,
        })
      : null;
  if (skillMessage?.kind === "no_ticket") {
    console.log(
      "[mirror-intake] no delivered ticket; notice posted, no thread",
      {
        repoFullName,
        prNumber: githubPRNumber,
        outcome: "no_ticket",
        referencedCount: skillMessage.referencedCount,
        notice: skillMessage.notice,
      },
    );
    if (intent.kind === "pr-merged") {
      scheduleBranchRecords({
        repoFullName,
        installationId: appInstallationId,
        deliveryId,
        intent,
        config: skillMessage.config,
        referencedKeys: skillMessage.referencedKeys,
        notice: skillMessage.notice,
      });
    }
    return;
  }
  if (viaRepoLookup && !skillMessage) {
    throw new WebhookSkip(
      "unconfigured_repo",
      `No '${PR_MERGED_SKILL_NAME}' skill for ${repoFullName}`,
      { installationId, accountLogin, repoFullName, intent: intent.kind },
    );
  }

  const message: DBUserMessage = {
    type: "user",
    model: null,
    parts: [{ type: "text", text: skillMessage ? skillMessage.text : prompt }],
    timestamp: new Date().toISOString(),
  };
  console.log("[mirror-intake] creating task", {
    repoFullName,
    organizationId,
    mode,
    intent: intent.kind,
  });

  await newThreadInternal({
    userId: ownerUserId,
    organizationId,
    shadow,
    message,
    githubRepoFullName: repoFullName,
    baseBranchName: baseBranch ?? undefined,
    headBranchName: headBranch ?? undefined,
    githubPRNumber,
    githubIssueNumber,
    sourceType: "automation",
    // Traceability + the finish hook's routing key: a thread stamped with the
    // merged-PR skill is the one the audit executor acts on.
    ...(skillMessage ? { sourceMetadata: skillMessage.sourceMetadata } : {}),
  });
}
