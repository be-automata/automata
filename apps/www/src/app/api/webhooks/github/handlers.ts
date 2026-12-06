import { db } from "@/lib/db";
import {
  updateGitHubPR,
  getOctokitForApp,
  getIsPRAuthor,
  getIsIssueAuthor,
  parseRepoFullName,
} from "@/lib/github";
import { getGithubPR } from "@terragon/shared/model/github";
import { handleAppMention } from "./handle-app-mention";
import { handleOrgLaneMention, isOrgLaneRepo } from "./org-mention-lane";
import { resolveReviewDraftPolicy } from "@/server-lib/review/resolve-review-draft-policy";
import {
  isAppMentioned,
  getDiffContextStr,
  fetchReviewCommentThreadContext,
} from "./utils";
import { EmitterWebhookEvent } from "@octokit/webhooks";
import {
  getPullRequestAutomationsForRepo,
  getIssueAutomationsForRepo,
} from "@terragon/shared/model/automations";
import {
  PullRequestTriggerConfig,
  IssueTriggerConfig,
  isCompanionAutomation,
} from "@terragon/shared/automations";
import {
  runPullRequestAutomation,
  runIssueAutomation,
} from "@/server-lib/automations";
import { Automation } from "@terragon/shared/db/types";
import {
  buildPrKey,
  upsertDesiredHead,
} from "@terragon/shared/model/supersede-recheck";
import { createMirrorTask } from "./mirror-intake";
import { FIX_BRANCH_PREFIX } from "@terragon/shared/self-heal/fix-paths";
import {
  clearFindingFixReady,
  markFindingFixReady,
} from "@/server-lib/audit/mark-fix-ready";
import { logSelfHealDecision } from "@/server-lib/audit/decision-log";
import { resolveBotLogin } from "@/server-lib/review/bot-login";
import { normalizeLabel } from "@/server-lib/audit/render-issue";
import { isAuditFixAction } from "@/server-lib/review/review-skill";
import { getPostHogServer } from "@/lib/posthog-server";
import { waitUntil } from "@/lib/wait-until";
import { mapLimit } from "@/lib/map-limit";
import { isDeliveryLoopOwned } from "@/server-lib/delivery/exclusions";
import { deferWebhookWork, errorText } from "./defer-webhook-work";
// publicAppUrl is used within utils via postBillingLinkComment
export type PullRequestEvent = EmitterWebhookEvent<"pull_request">["payload"];
// The issue actions routed to handleIssueEvent / handleIssueLabeledMirror.
export type IssueEvent = EmitterWebhookEvent<
  "issues.opened" | "issues.labeled"
>["payload"];
// R7: the issue actions that withdraw a self-heal finding's readiness.
export type IssueUnreadyEvent = EmitterWebhookEvent<
  "issues.closed" | "issues.unlabeled"
>["payload"];
// A reopened issue restores a self-heal finding's readiness (the inverse of R7).
export type IssueReopenedEvent =
  EmitterWebhookEvent<"issues.reopened">["payload"];
export type IssueCommentEvent = EmitterWebhookEvent<"issue_comment">["payload"];
export type PullRequestReviewCommentEvent =
  EmitterWebhookEvent<"pull_request_review_comment">["payload"];
export type PullRequestReviewEvent =
  EmitterWebhookEvent<"pull_request_review">["payload"];
export type CheckRunEvent = EmitterWebhookEvent<"check_run">["payload"];
export type CheckSuiteEvent = EmitterWebhookEvent<"check_suite">["payload"];
export type WorkflowRunEvent = EmitterWebhookEvent<"workflow_run">["payload"];

// Issue labels prod's WORKFLOW.md routes to a task (mirror-intake, pilot).
const MIRRORED_ISSUE_LABELS = new Set(["bug", "enhancement"]);

// octokit types `installation` on some event payloads but not others (e.g. it's
// on issue_comment but not issues/pull_request); it is present on every real
// delivery from a GitHub App install. Read it uniformly.
function installationIdOf(event: unknown): number | undefined {
  return (event as { installation?: { id?: number } } | null)?.installation?.id;
}

// Handle pull request events
export async function handlePullRequestStatusChange(
  event: PullRequestEvent,
): Promise<void> {
  try {
    const repoName = event.repository.full_name;
    const prNumber = event.pull_request.number;
    const pr = await getGithubPR({ db, repoFullName: repoName, prNumber });
    if (!pr) {
      return;
    }
    console.log(
      `Processing ${event.action} event for PR #${prNumber} in ${repoName}`,
    );
    // Update the PR status
    await updateGitHubPR({
      repoFullName: repoName,
      prNumber,
      createIfNotFound: false,
    });
    console.log(`Successfully updated PR #${prNumber} status in ${repoName}`);
    return;
  } catch (error) {
    console.error("Error updating pull request status:", error);
    throw error;
  }
}

/**
 * A retarget: a `pull_request.edited` whose payload carries `changes.base` (the
 * base branch changed, e.g. GitHub moved a stacked PR onto its merged parent's
 * base). Returns the base ref before the change (null when the payload omits
 * it), or undefined when the event is not a retarget: every other action, and
 * an `edited` that only changed the title or body.
 */
export function baseRetargetedFrom(
  event: PullRequestEvent,
): string | null | undefined {
  if (event.action !== "edited") return undefined;
  const base = event.changes?.base;
  if (!base) return undefined;
  return base.ref?.from ?? null;
}

export async function handlePullRequestUpdated(
  event: PullRequestEvent,
  /** #127: the webhook's X-GitHub-Delivery id, threaded to the dispatch. */
  deliveryId?: string,
): Promise<void> {
  const repoFullName = event.repository.full_name;
  const prNumber = event.pull_request.number;
  // `edited` reaches this handler for every edit; only a retarget changes what
  // a review would see. A title/body edit triggers nothing, before any read.
  if (event.action === "edited" && baseRetargetedFrom(event) === undefined) {
    return;
  }
  console.log(
    `Pull request updated: ${event.action} for PR #${prNumber} in ${repoFullName}`,
  );
  try {
    // Get all pull request automations for this repository
    const automations = await getPullRequestAutomationsForRepo({
      db,
      repoFullName,
    });
    if (automations.length === 0) {
      return;
    }
    console.log(
      `Found ${automations.length} pull request automations for ${repoFullName}`,
    );
    // #125 C5: record the newest head for this PR (durable desired head) —
    // ONCE per distinct org on this delivery, not once per automation.
    // Compare-and-set on GitHub's timestamp so an out-of-order delivery never
    // moves it backwards. Best-effort; a failure never blocks the runs. This
    // handler only receives diff-affecting actions (opened / ready_for_review
    // / synchronize / a retarget). A retarget keeps the head sha, so the
    // compare-and-set leaves the desired head where it was.
    // Review automations only: the desired head feeds the review lane's
    // discard+recheck, which a PR companion never takes part in.
    if (deliveryId) {
      const orgIds = [
        ...new Set(
          automations
            .filter((a) => !isCompanionAutomation(a))
            .map((a) => a.organizationId)
            .filter((o): o is string => o !== null),
        ),
      ];
      await Promise.all(
        orgIds.map((orgId) =>
          upsertDesiredHead({
            db,
            prKey: buildPrKey({
              orgId,
              repoFullName,
              prNumber: event.pull_request.number,
            }),
            sha: event.pull_request.head.sha,
            webhookAt: new Date(event.pull_request.updated_at),
            deliveryId,
          }).catch((error) =>
            console.error(
              "[github webhook] desired-head upsert failed (non-fatal)",
              {
                repoFullName,
                error: error instanceof Error ? error.message : String(error),
              },
            ),
          ),
        ),
      );
    }
    // Ack fast. Every automation run makes many sequential GitHub round trips
    // (App token mints, the PR read, the skill override, the review-context
    // prefetch) and creates a thread; awaited inline they outran GitHub's 10s
    // delivery timeout, which GitHub records as a failure and never retries.
    // The response never depended on them (this handler swallows every
    // error), so they run after it. Idempotency is unchanged: the delivery id
    // still reaches the dispatch, and the desired head above is already
    // durable before the ack.
    waitUntil(
      runPullRequestAutomations(event, automations, deliveryId).catch(
        (error) => {
          console.error("Error handling pull request updated event:", error);
        },
      ),
    );
  } catch (error) {
    console.error("Error handling pull request updated event:", error);
  }
}

const AUTOMATION_CONCURRENCY = 5;
// #447: issue automations run in waitUntil, which Workers cancels 30s after the
// response. A batch of 5 took ~5s in prod, so 20s leaves room for the runs in
// flight when the last one starts.
const ISSUE_AUTOMATION_START_BUDGET_MS = 20_000;

async function runPullRequestAutomations(
  event: PullRequestEvent,
  automations: Automation[],
  deliveryId: string | undefined,
): Promise<void> {
  // All of this shares ONE waitUntil budget (on Workers, 30s after the
  // response), so no pause between runs and no lock-step batches: at most
  // AUTOMATION_CONCURRENCY in flight, a free lane takes the next at once.
  const failures: unknown[] = [];
  await mapLimit(automations, AUTOMATION_CONCURRENCY, async (automation) => {
    try {
      await handlePullRequestAutomation(event, automation, deliveryId);
    } catch (error) {
      failures.push(error);
    }
  });
  console.log(
    `Successfully handled ${automations.length - failures.length} pull request automations`,
  );
  if (failures.length > 0) {
    console.error(
      `Error handling ${failures.length} pull request automations: ${failures.join(", ")}`,
    );
  }
}

async function handlePullRequestAutomation(
  event: PullRequestEvent,
  automation: Automation,
  deliveryId?: string,
): Promise<void> {
  const prNumber = event.pull_request.number;
  const repoFullName = event.repository.full_name;
  if (automation.repoFullName !== repoFullName) {
    return;
  }

  const config = automation.triggerConfig as PullRequestTriggerConfig;
  // Check if this automation should trigger for the current event
  let shouldTrigger = false;
  switch (event.action) {
    case "opened":
    case "ready_for_review": {
      shouldTrigger = !!config.on.open;
      break;
    }
    case "synchronize": {
      shouldTrigger = !!config.on.update;
      break;
    }
    case "edited": {
      // A retarget changes the PR's diff although its head did not move, so
      // it is reviewed like a push (same `on.update` switch). The run is a
      // NEW thread with its own delivery id (the engine's idempotency key)
      // and stamps the new base, which the single writer's same-review key
      // includes: an earlier review at this same head is not a duplicate of
      // it. A title/body edit never triggers.
      shouldTrigger =
        baseRetargetedFrom(event) !== undefined && !!config.on.update;
      break;
    }
    default: {
      shouldTrigger = false;
    }
  }
  if (!shouldTrigger) {
    console.log(
      `Automation ${automation.id} not configured to trigger on ${event.action}`,
    );
    return;
  }
  // Bot senders (legacy-orchestrator parity): a push or an opening done by a
  // bot — dependabot, or this App pushing its own branch — is not reviewed.
  // Keyed on the SENDER, not the PR author: a human pushing to a bot's branch
  // is still reviewed. ready_for_review is always a human act and stays in.
  // #509: except a delivery-loop fix-cycle push (sent by the App), which the
  // loop needs reviewed to get its verdict.
  if (
    config.filter.excludeBotSenders &&
    event.sender?.type === "Bot" &&
    (event.action === "opened" || event.action === "synchronize") &&
    !(await isDeliveryLoopOwned({
      repoFullName,
      headRef: event.pull_request.head?.ref,
      prNumber,
    }))
  ) {
    console.log(
      `Skipping automation ${automation.id} for PR #${prNumber} in ${repoFullName}: ${event.action} sent by bot ${event.sender.login}`,
    );
    return;
  }
  // Draft-PR gate. Drafts are skipped by DEFAULT; a repo or org opts in via
  // the dashboard (or, legacy, the automation's includeDraftPRs filter).
  // Resolved live so a dashboard change applies to the next webhook.
  if (event.pull_request.draft) {
    const reviewDrafts = await resolveReviewDraftPolicy({
      db,
      organizationId: automation.organizationId,
      repoFullName,
      automationIncludeDraftPrs: config.filter.includeDraftPRs,
    });
    if (!reviewDrafts) {
      console.log(
        `Skipping automation ${automation.id} for draft PR #${prNumber} in ${repoFullName} (repo draft policy = ignore)`,
      );
      return;
    }
  }
  const baseChangedFrom = baseRetargetedFrom(event);
  const prAuthorUserName = event.pull_request.user?.login;
  // Unconditional routing (mirror parity): match every PR regardless of author.
  if (config.filter.includeAllAuthors) {
    console.log(
      `Triggering automation ${automation.id} for PR #${prNumber} in ${repoFullName} (${event.action}, all-authors)`,
    );
    await runPullRequestAutomation({
      automationId: automation.id,
      userId: automation.userId,
      prEventAction: event.action,
      repoFullName,
      prNumber,
      source: "automated",
      deliveryId,
      ...(baseChangedFrom !== undefined ? { baseChangedFrom } : {}),
    }).catch((error) => {
      console.error(
        `Error running automation ${automation.id} for PR #${prNumber} in ${repoFullName}:`,
        error,
      );
    });
    return;
  }
  const isPRAuthor = await getIsPRAuthor({
    userId: automation.userId,
    repoFullName,
    prNumber,
  });

  let authorMatches = isPRAuthor;
  if (
    !authorMatches &&
    config.filter.includeOtherAuthors &&
    prAuthorUserName &&
    config.filter.otherAuthors
  ) {
    const allowedAuthors = config.filter.otherAuthors
      .split(",")
      .map((author) => author.trim().toLowerCase());
    if (allowedAuthors.includes(prAuthorUserName.toLowerCase())) {
      authorMatches = true;
    }
  }
  if (!authorMatches) {
    console.log(
      `Skipping automation ${automation.id} - PR author ${prAuthorUserName} not in allowed list`,
    );
    return;
  }
  console.log(
    `Triggering automation ${automation.id} for PR #${prNumber} in ${repoFullName} (${event.action})`,
  );
  await runPullRequestAutomation({
    automationId: automation.id,
    userId: automation.userId,
    prEventAction: event.action,
    repoFullName,
    prNumber,
    source: "automated",
    deliveryId,
    ...(baseChangedFrom !== undefined ? { baseChangedFrom } : {}),
  }).catch((error) => {
    console.error(
      `Error running automation ${automation.id} for PR #${prNumber} in ${repoFullName}:`,
      error,
    );
  });
}

// Handle issue comment events
export async function handleIssueCommentEvent(
  event: IssueCommentEvent,
): Promise<void> {
  try {
    // Only process newly created comments
    if (event.action !== "created") {
      console.log(`Ignoring issue_comment action: ${event.action}`);
      return;
    }
    if (event.comment.user === null) {
      console.log("Ignoring issue comment event: Comment user is null");
      return;
    }
    const commentBody = event.comment.body;
    const issueNumber = event.issue.number;
    const issueType = event.issue.pull_request ? "pull_request" : "issue";
    const commentUsername = event.comment.user.login;
    const commentUserId = event.comment.user.id;
    const repoFullName = event.repository.full_name;
    // Check if the comment mentions our app
    if (!isAppMentioned(commentBody)) {
      console.log(
        `Comment on ${issueType} #${issueNumber} does not mention the app`,
      );
      return;
    }
    // The org-owned mention lane owns every mention on a repo that enabled it
    // (orgLane github_mention automation); the per-user path below is skipped.
    if (
      await handleOrgLaneMention({
        repoFullName,
        installationId: installationIdOf(event),
        isPullRequest: issueType === "pull_request",
        issueOrPrNumber: issueNumber,
        commentKind: "issue",
        comment: {
          id: event.comment.id,
          body: commentBody,
          authorAssociation: event.comment.author_association,
          user: { login: commentUsername, type: event.comment.user.type },
        },
      })
    ) {
      return;
    }
    console.log(
      `Processing app mention in comment on ${issueType} #${issueNumber} in ${repoFullName} by ${commentUsername}`,
    );
    // Handle the app mention (this will check for automations internally)
    await handleAppMention({
      repoFullName,
      installationId: installationIdOf(event),
      issueOrPrType: issueType,
      issueOrPrNumber: issueNumber,
      commentId: event.comment.id,
      commentBody,
      commentGitHubAccountId: commentUserId,
      commentGitHubUsername: commentUsername,
      commentType: "issue_comment",
      issueContext:
        issueType === "issue"
          ? `**${event.issue.title}**\n\n${event.issue.body ?? ""}`
          : undefined,
    });
    return;
  } catch (error) {
    console.error("Error handling issue comment event:", error);
    throw error;
  }
}

// Handle pull request review comment events
export async function handlePullRequestReviewCommentEvent(
  event: PullRequestReviewCommentEvent,
): Promise<void> {
  try {
    // Only process newly created comments
    if (event.action !== "created") {
      console.log(
        `Ignoring pull_request_review_comment action: ${event.action}`,
      );
      return;
    }
    if (event.comment.user === null) {
      console.log(
        "Ignoring pull request review comment event: Comment user is null",
      );
      return;
    }
    const commentBody = event.comment.body;
    const prNumber = event.pull_request.number;
    const repoFullName = event.repository.full_name;
    const commentUsername = event.comment.user.login;
    const commentUserId = event.comment.user.id;

    // Check if the comment mentions our app
    if (!isAppMentioned(commentBody)) {
      console.log(
        `Review comment on PR #${prNumber} in ${repoFullName} does not mention the app`,
      );
      return;
    }
    if (
      await handleOrgLaneMention({
        repoFullName,
        installationId: installationIdOf(event),
        isPullRequest: true,
        issueOrPrNumber: prNumber,
        commentKind: "review_comment",
        comment: {
          id: event.comment.id,
          body: commentBody,
          authorAssociation: event.comment.author_association,
          user: { login: commentUsername, type: event.comment.user.type },
          path: event.comment.path,
          line: event.comment.line ?? event.comment.original_line ?? null,
          diffHunk: event.comment.diff_hunk,
          inReplyToId: event.comment.in_reply_to_id ?? null,
        },
      })
    ) {
      return;
    }
    console.log(
      `Processing app mention in review comment on PR #${prNumber} in ${repoFullName} by ${commentUsername}`,
    );

    // Extract diff context for PR review comments
    const diffContext = getDiffContextStr(event.comment);
    // Fetch review comment thread context if this is a reply
    let commentContext: string | undefined;
    if (event.comment.in_reply_to_id) {
      const [owner, repo] = parseRepoFullName(repoFullName);
      const octokit = await getOctokitForApp({ owner, repo });
      commentContext = await fetchReviewCommentThreadContext({
        octokit,
        owner,
        repo,
        prNumber,
        currentCommentId: event.comment.id,
        inReplyToId: event.comment.in_reply_to_id,
      });
    }

    // Handle the app mention (this will check for automations internally)
    await handleAppMention({
      repoFullName,
      installationId: installationIdOf(event),
      issueOrPrNumber: prNumber,
      issueOrPrType: "pull_request",
      commentId: event.comment.id,
      commentBody,
      commentGitHubAccountId: commentUserId,
      commentGitHubUsername: commentUsername,
      commentType: "review_comment",
      diffContext,
      commentContext,
    });

    return;
  } catch (error) {
    console.error("Error handling pull request review comment event:", error);
    throw error;
  }
}

// Handle pull request review events
export async function handlePullRequestReviewEvent(
  event: PullRequestReviewEvent,
): Promise<void> {
  try {
    // Only process newly submitted reviews
    if (event.action !== "submitted") {
      console.log(`Ignoring pull_request_review action: ${event.action}`);
      return;
    }
    if (event.review.user === null) {
      console.log("Ignoring pull request review event: Review user is null");
      return;
    }

    const reviewBody = event.review.body;
    const prNumber = event.pull_request.number;
    const repoFullName = event.repository.full_name;
    const reviewUsername = event.review.user.login;
    const reviewUserId = event.review.user.id;

    // Check if the review body exists and mentions our app
    if (!reviewBody || !isAppMentioned(reviewBody)) {
      console.log(
        `Review on PR #${prNumber} in ${repoFullName} does not mention the app or has no body`,
      );
      return;
    }
    // The org lane answers comments only (legacy parity): a review BODY on a
    // repo that enabled it is neither answered nor sent down the per-user path.
    if (await isOrgLaneRepo(repoFullName)) {
      console.log(
        `[org-mention] skip: review body mention on PR #${prNumber} in ${repoFullName} (org lane answers comments only)`,
      );
      return;
    }
    console.log(
      `Processing app mention in review on PR #${prNumber} in ${repoFullName} by ${reviewUsername}`,
    );

    // Note: PR reviews themselves don't support reactions, only review comments do
    // So we'll just handle the app mention without adding a reaction

    // Handle the app mention (this will check for automations internally)
    await handleAppMention({
      repoFullName,
      installationId: installationIdOf(event),
      issueOrPrNumber: prNumber,
      issueOrPrType: "pull_request",
      commentId: event.review.id,
      commentBody: reviewBody,
      commentGitHubUsername: reviewUsername,
      commentGitHubAccountId: reviewUserId,
    });
    return;
  } catch (error) {
    console.error("Error handling pull request review event:", error);
    throw error;
  }
}

// Handle check run events
export async function handleCheckRunEvent(event: CheckRunEvent): Promise<void> {
  try {
    const repoFullName = event.repository.full_name;
    const checkRun = event.check_run;
    const prNumbers = checkRun.pull_requests.map((pr) => pr.number);
    if (prNumbers.length === 0) {
      console.log(`Check run ${checkRun.id} has no associated PRs`);
      return;
    }
    console.log(
      `Processing check run ${event.action} for PRs: ${prNumbers.map((pr) => `#${pr}`).join(", ")} in ${repoFullName}`,
    );
    await Promise.all(
      prNumbers.map(async (prNumber) => {
        await updateGitHubPR({
          repoFullName,
          prNumber,
          createIfNotFound: false,
        });
      }),
    );
    console.log(
      `Successfully updated check status for PRs: ${prNumbers.map((pr) => `#${pr}`).join(", ")} in ${repoFullName}`,
    );
    return;
  } catch (error) {
    console.error("Error handling check run event:", error);
    throw error;
  }
}

// Handle check suite events
export async function handleCheckSuiteEvent(
  event: CheckSuiteEvent,
): Promise<void> {
  try {
    const repoFullName = event.repository.full_name;
    const checkSuite = event.check_suite;
    // Get PRs associated with this check suite
    const prNumbers = checkSuite.pull_requests.map((pr) => pr.number);
    if (prNumbers.length === 0) {
      console.log(`Check suite ${checkSuite.id} has no associated PRs`);
      return;
    }
    console.log(
      `Processing check suite ${event.action} for PRs: ${prNumbers.map((pr) => `#${pr}`).join(", ")} in ${repoFullName}`,
    );
    // Update each associated PR
    await Promise.all(
      prNumbers.map(async (prNumber) => {
        await updateGitHubPR({
          repoFullName,
          prNumber,
          createIfNotFound: false,
        });
      }),
    );
    console.log(
      `Successfully updated check status for PRs: ${prNumbers.map((pr) => `#${pr}`).join(", ")} in ${repoFullName}`,
    );
    return;
  } catch (error) {
    console.error("Error handling check suite event:", error);
    throw error;
  }
}

// Handle issue events
export async function handleIssueEvent(
  event: IssueEvent,
  /** #447: the webhook's X-GitHub-Delivery id, for the deferred work's logs. */
  deliveryId?: string,
): Promise<void> {
  const repoFullName = event.repository.full_name;
  const issueNumber = event.issue.number;
  console.log(
    `Issue event: ${event.action} for issue #${issueNumber} in ${repoFullName}`,
  );
  try {
    // Get all issue automations for this repository
    const automations = await getIssueAutomationsForRepo({
      db,
      repoFullName,
    });
    if (automations.length === 0) {
      return;
    }
    console.log(
      `Found ${automations.length} issue automations for ${repoFullName}`,
    );
    // #447: ack fast, as #422 did for pull_request.synchronize. A run makes
    // GitHub round trips (the author check, token mints) and creates a
    // thread; awaited inline, plus a 1s pause per batch, issues.opened acks
    // reached GitHub's 10s delivery timeout, and GitHub never retries a
    // timed-out delivery. The response never depended on them (this handler
    // swallows every error), so they run after it.
    deferWebhookWork({
      deliveryId,
      eventName: `issues.${event.action}`,
      label: "issue automations",
      work: () => runIssueAutomations(event, automations, deliveryId),
    });
  } catch (error) {
    console.error("Error handling issue event:", error);
  }
}

async function runIssueAutomations(
  event: IssueEvent,
  automations: Automation[],
  deliveryId: string | undefined,
): Promise<void> {
  // One waitUntil budget for all of them: at most AUTOMATION_CONCURRENCY in
  // flight, a free lane takes the next at once, no pause between runs. Workers
  // cancels waitUntil work 30s after the response, so no run starts past
  // ISSUE_AUTOMATION_START_BUDGET_MS: one never started is named in the log
  // below, where one cut off mid-run would leave no trace.
  const startedAt = Date.now();
  const failures: unknown[] = [];
  const notStarted: string[] = [];
  await mapLimit(automations, AUTOMATION_CONCURRENCY, async (automation) => {
    if (Date.now() - startedAt > ISSUE_AUTOMATION_START_BUDGET_MS) {
      notStarted.push(automation.id);
      return;
    }
    try {
      await handleIssueAutomation(event, automation, deliveryId);
    } catch (error) {
      failures.push(error);
    }
  });
  console.log(
    `Successfully handled ${automations.length - notStarted.length - failures.length} issue automations (delivery ${deliveryId ?? "unknown"})`,
  );
  if (notStarted.length > 0) {
    console.error(
      "[github webhook] issue automations not started: past the waitUntil budget",
      {
        deliveryId: deliveryId ?? null,
        eventName: `issues.${event.action}`,
        repoFullName: event.repository.full_name,
        issueNumber: event.issue.number,
        automationIds: notStarted,
      },
    );
  }
  if (failures.length > 0) {
    console.error(
      `Error handling ${failures.length} issue automations (delivery ${deliveryId ?? "unknown"}): ${failures.map(errorText).join(", ")}`,
    );
  }
}

function normalizeLabels(labels: readonly string[] | undefined): string[] {
  return (labels ?? []).map(normalizeLabel).filter(Boolean);
}

function issueLabelNames(event: IssueEvent): string[] {
  return (event.issue.labels ?? []).map((label) => label?.name ?? "");
}

async function markSelfHealFindingReady(
  event: IssueEvent | IssueReopenedEvent,
  automation: Automation,
  reasonPrefix = "",
): Promise<void> {
  const repoFullName = event.repository.full_name;
  const issueNumber = event.issue.number;
  const organizationId = automation.organizationId;
  if (!organizationId) {
    console.log(
      `[self-heal] automation ${automation.id} has no organization; issue #${issueNumber} not marked`,
    );
    return;
  }
  const result = await markFindingFixReady({
    db,
    organizationId,
    repoFullName,
    issueNumber,
    issueAuthorLogin: event.issue.user?.login,
    botLogin: resolveBotLogin(),
    now: new Date(),
  });
  try {
    logSelfHealDecision(
      {
        log: (line) => console.log(line),
        capture: (name, properties) =>
          getPostHogServer().capture({
            distinctId: automation.userId,
            event: name,
            properties,
          }),
      },
      {
        organizationId,
        repoFullName,
        runId: `issue-${issueNumber}`,
        fingerprint: result.fingerprint ?? "-",
        decision: "claim",
        reason: `${reasonPrefix}${result.outcome}`,
        mode: "on",
      },
    );
  } catch (error: unknown) {
    console.error(
      "[self-heal] decision log failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * R7: issues.closed / issues.unlabeled (an audit-fix automation's trigger
 * label) withdraw the ledger finding's readiness, so the dispatcher does not
 * start a fix nobody asked for any more. The same shape as the mark: one DB
 * write per audit-fix automation's org, zero GitHub calls. Never throws.
 */
export async function handleSelfHealIssueUnready(
  event: IssueUnreadyEvent,
): Promise<void> {
  const repoFullName = event.repository.full_name;
  const issueNumber = event.issue.number;
  try {
    const removed =
      event.action === "unlabeled" ? normalizeLabel(event.label?.name) : null;
    if (event.action === "unlabeled" && !removed) return;
    const automations = (
      await getIssueAutomationsForRepo({ db, repoFullName })
    ).filter(
      (automation) =>
        automation.repoFullName === repoFullName &&
        isAuditFixAction(automation.action) &&
        automation.organizationId !== null &&
        (removed === null ||
          normalizeLabels(
            (automation.triggerConfig as IssueTriggerConfig).filter.labels,
          ).includes(removed)),
    );
    const orgs = new Map<string, Automation>();
    for (const automation of automations) {
      if (automation.organizationId) {
        orgs.set(automation.organizationId, automation);
      }
    }
    for (const [organizationId, automation] of orgs) {
      const result = await clearFindingFixReady({
        db,
        organizationId,
        repoFullName,
        issueNumber,
      });
      if (result.outcome === "not_a_ledger_issue") continue;
      logSelfHealDecision(
        {
          log: (line) => console.log(line),
          capture: (name, properties) =>
            getPostHogServer().capture({
              distinctId: automation.userId,
              event: name,
              properties,
            }),
        },
        {
          organizationId,
          repoFullName,
          runId: `issue-${issueNumber}`,
          fingerprint: result.fingerprint ?? "-",
          decision: "skip",
          reason: `unready_${event.action}_${result.outcome}`,
          mode: "on",
        },
      );
    }
  } catch (error: unknown) {
    console.error(
      "[self-heal] issue unready failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * The inverse of R7 for a reopen. When a merged fix regresses, the audit
 * reopens the finding (status open) and its issue, which still carries the
 * trigger label: no issues.labeled fires and R7 already cleared the
 * readiness on close, so nothing would dispatch the finding again. An
 * issues.reopened delivery re-marks it ready through the same guarded path
 * as the label trigger (ledger membership, bot author, status open, script
 * check), once per org, for every audit-fix automation whose filter labels
 * are all on the issue and whose exclude labels are not. Only audit-fix
 * automations are considered: a reopen never starts an agent run.
 * DB-only (zero GitHub calls); never throws.
 */
export async function handleSelfHealIssueReopened(
  event: IssueReopenedEvent,
): Promise<void> {
  const repoFullName = event.repository.full_name;
  try {
    const issueLabels = new Set(
      normalizeLabels(
        (event.issue.labels ?? []).map((label) => label?.name ?? ""),
      ),
    );
    const automations = (
      await getIssueAutomationsForRepo({ db, repoFullName })
    ).filter((automation) => {
      if (
        automation.repoFullName !== repoFullName ||
        !isAuditFixAction(automation.action) ||
        automation.organizationId === null
      ) {
        return false;
      }
      const config = automation.triggerConfig as IssueTriggerConfig;
      if (!config.on.labeled && !config.on.open) return false;
      const filterLabels = normalizeLabels(config.filter.labels);
      const excludeLabels = normalizeLabels(config.filter.excludeLabels);
      return (
        filterLabels.length > 0 &&
        filterLabels.every((label) => issueLabels.has(label)) &&
        !excludeLabels.some((label) => issueLabels.has(label))
      );
    });
    const orgs = new Map<string, Automation>();
    for (const automation of automations) {
      if (automation.organizationId && !orgs.has(automation.organizationId)) {
        orgs.set(automation.organizationId, automation);
      }
    }
    for (const automation of orgs.values()) {
      await markSelfHealFindingReady(event, automation, "reopened_");
    }
  } catch (error: unknown) {
    console.error(
      "[self-heal] issue reopen failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
}

async function handleIssueAutomation(
  event: IssueEvent,
  automation: Automation,
  deliveryId: string | undefined,
): Promise<void> {
  const issueNumber = event.issue.number;
  const repoFullName = event.repository.full_name;
  if (automation.repoFullName !== repoFullName) {
    return;
  }
  const config = automation.triggerConfig as IssueTriggerConfig;
  // Check if this automation should trigger for the current event
  const filterLabels = normalizeLabels(config.filter.labels);
  const excludeLabels = normalizeLabels(config.filter.excludeLabels);
  const issueLabels = new Set(normalizeLabels(issueLabelNames(event)));
  let shouldTrigger = false;
  switch (event.action) {
    case "opened": {
      shouldTrigger = !!config.on.open;
      break;
    }
    case "labeled": {
      const added = normalizeLabel(event.label?.name);
      if (added) {
        issueLabels.add(added);
      }
      shouldTrigger =
        !!config.on.labeled && !!added && filterLabels.includes(added);
      break;
    }
    default: {
      shouldTrigger = false;
    }
  }
  if (!shouldTrigger) {
    console.log(
      `Automation ${automation.id} not configured to trigger on ${event.action}`,
    );
    return;
  }
  const labelsMatch =
    filterLabels.every((label) => issueLabels.has(label)) &&
    !excludeLabels.some((label) => issueLabels.has(label));
  if (!labelsMatch) {
    console.log(
      `Skipping automation ${automation.id} - labels filter not satisfied for issue #${issueNumber}`,
    );
    return;
  }
  // Self-heal fix loop (BULK-01, WH-01): only mark the ledger finding ready;
  // the dispatcher starts runs. Runs before any author API check so this path
  // makes zero GitHub calls.
  if (isAuditFixAction(automation.action)) {
    await markSelfHealFindingReady(event, automation);
    return;
  }
  // A label added to a closed issue must not start delivery work. Read from the
  // payload, so the skip costs no GitHub call.
  if (event.issue.state === "closed") {
    console.log(
      `Skipping issue automation ${automation.id} for ${repoFullName}#${issueNumber}: issue-closed`,
    );
    getPostHogServer().capture({
      distinctId: automation.userId,
      event: "automation_skipped",
      properties: {
        automationId: automation.id,
        repoFullName,
        issueNumber,
        reason: "issue-closed",
      },
    });
    return;
  }
  const issueAuthorUserName = event.issue.user?.login;
  // Unconditional routing (mirror parity): match every issue regardless of author.
  if (config.filter.includeAllAuthors) {
    console.log(
      `Triggering automation ${automation.id} for issue #${issueNumber} in ${repoFullName} (${event.action}, all-authors)`,
    );
    await runIssueAutomation({
      automationId: automation.id,
      userId: automation.userId,
      issueEventAction: event.action,
      repoFullName,
      issueNumber,
      source: "automated",
    }).catch((error) => {
      console.error(
        `Error running automation ${automation.id} for issue #${issueNumber} in ${repoFullName} (delivery ${deliveryId ?? "unknown"}):`,
        error,
      );
    });
    return;
  }
  const isIssueAuthor = await getIsIssueAuthor({
    userId: automation.userId,
    repoFullName,
    issueNumber,
  });

  let authorMatches = isIssueAuthor;
  if (
    !authorMatches &&
    config.filter.includeOtherAuthors &&
    issueAuthorUserName &&
    config.filter.otherAuthors
  ) {
    const allowedAuthors = config.filter.otherAuthors
      .split(",")
      .map((author) => author.trim().toLowerCase());
    if (allowedAuthors.includes(issueAuthorUserName.toLowerCase())) {
      authorMatches = true;
    }
  }
  if (!authorMatches) {
    console.log(
      `Skipping automation ${automation.id} - Issue author ${issueAuthorUserName} not in allowed list`,
    );
    return;
  }
  console.log(
    `Triggering automation ${automation.id} for issue #${issueNumber} in ${repoFullName} (${event.action})`,
  );
  await runIssueAutomation({
    automationId: automation.id,
    userId: automation.userId,
    issueEventAction: event.action,
    repoFullName,
    issueNumber,
    source: "automated",
  }).catch((error) => {
    console.error(
      `Error running automation ${automation.id} for issue #${issueNumber} in ${repoFullName} (delivery ${deliveryId ?? "unknown"}):`,
      error,
    );
  });
}

// ---------------------------------------------------------------------------
// Mirror-intake (pilot). Event classes prod's WORKFLOW.md routes to a
// skill but the chassis has no task-creation path for. Each creates one org-
// attributed task (shadow when the installation is in shadow mode). See
// mirror-intake.ts + deploy/PILOT-RUNBOOK.md. These intentionally propagate a
// WebhookSkip for an unbound installation so the route fast-acks 2xx (WI-8).
// ---------------------------------------------------------------------------

// pull_request.review_requested + pull_request.closed(merged=true)
export async function handlePullRequestMirror(
  event: PullRequestEvent,
  deliveryId?: string,
): Promise<void> {
  const repoFullName = event.repository.full_name;
  const installationId = installationIdOf(event);
  const accountLogin = event.repository.owner?.login;
  const pr = event.pull_request;
  if (event.action === "review_requested") {
    await createMirrorTask({
      repoFullName,
      installationId,
      accountLogin,
      intent: {
        kind: "pr-review-requested",
        prNumber: pr.number,
        headBranch: pr.head?.ref,
        baseBranch: pr.base?.ref,
      },
    });
    return;
  }
  if (event.action === "closed" && pr.merged) {
    await createMirrorTask({
      repoFullName,
      installationId,
      accountLogin,
      deliveryId,
      intent: {
        kind: "pr-merged",
        prNumber: pr.number,
        baseBranch: pr.base?.ref,
        // Carried for the post-merge audit skill (ADR-008): the trigger block
        // and the server-side ticket-key extraction read these.
        headBranch: pr.head?.ref,
        title: pr.title,
        body: pr.body,
        htmlUrl: pr.html_url,
        mergedBy: pr.merged_by?.login,
        mergeCommitSha: pr.merge_commit_sha,
        mergedAt: pr.merged_at,
      },
    });
  }
}

// pull_request_review.submitted with state === "changes_requested"
export async function handlePullRequestReviewMirror(
  event: PullRequestReviewEvent,
): Promise<void> {
  if (event.action !== "submitted") {
    return;
  }
  if (event.review.state !== "changes_requested") {
    return;
  }
  // #509: the delivery loop runs this PR's fix cycles itself.
  if (
    await isDeliveryLoopOwned({
      repoFullName: event.repository.full_name,
      headRef: event.pull_request.head?.ref,
      prNumber: event.pull_request.number,
    })
  ) {
    return;
  }
  await createMirrorTask({
    repoFullName: event.repository.full_name,
    installationId: installationIdOf(event),
    accountLogin: event.repository.owner?.login,
    intent: {
      kind: "pr-changes-requested",
      prNumber: event.pull_request.number,
      headBranch: event.pull_request.head?.ref,
      baseBranch: event.pull_request.base?.ref,
    },
  });
}

// workflow_run.completed with conclusion === "failure"
export async function handleWorkflowRunEvent(
  event: WorkflowRunEvent,
): Promise<void> {
  if (event.action !== "completed") {
    return;
  }
  if (event.workflow_run.conclusion !== "failure") {
    return;
  }
  // GATE-01: CI on a self-heal fix branch is judged by the fix gate, never
  // turned into a ci-failure mirror task.
  if (event.workflow_run.head_branch?.startsWith(FIX_BRANCH_PREFIX)) {
    return;
  }
  // #509: so is CI on a delivery-loop PR (its fix cycles cover CI).
  if (
    await isDeliveryLoopOwned({
      repoFullName: event.repository.full_name,
      headRef: event.workflow_run.head_branch,
    })
  ) {
    return;
  }
  await createMirrorTask({
    repoFullName: event.repository.full_name,
    installationId: installationIdOf(event),
    accountLogin: event.repository.owner?.login,
    intent: {
      kind: "ci-failure",
      runName: event.workflow_run.name ?? "workflow",
      runId: event.workflow_run.id,
      headBranch: event.workflow_run.head_branch,
    },
  });
}

// issues.labeled with a mirrored label (bug|enhancement)
export async function handleIssueLabeledMirror(
  event: IssueEvent,
): Promise<void> {
  if (event.action !== "labeled") {
    return;
  }
  const label = "label" in event ? event.label?.name : undefined;
  if (!label || !MIRRORED_ISSUE_LABELS.has(label.toLowerCase())) {
    return;
  }
  await createMirrorTask({
    repoFullName: event.repository.full_name,
    installationId: installationIdOf(event),
    accountLogin: event.repository.owner?.login,
    intent: {
      kind: "issue-labeled",
      issueNumber: event.issue.number,
      label,
    },
  });
}
