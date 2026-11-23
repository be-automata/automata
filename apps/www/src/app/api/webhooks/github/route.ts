/*
 * GitHub Webhook Handler for Pull Request Status Updates and App Mentions
 *
 * GitHub App Setup:
 * 1. Go to Settings → Developer settings → GitHub Apps → Select your app
 *
 * 2. Configure Webhook Settings:
 *    - Webhook URL: https://your-domain.com/api/webhooks/github
 *    - Webhook secret: Generate a secure secret and add to .env as GITHUB_WEBHOOK_SECRET
 *
 * 3. Subscribe to Events:
 *    - In "Permissions & events" section
 *    - Under "Subscribe to events", check: Pull requests, Issues, Issue comments, Pull request review comments, Pull request reviews, Check runs, Check suites, Push
 *      (Push feeds the knowledge reconcile: ops checklist item, the App must
 *      be subscribed to push events or default-branch merges are never recorded)
 *
 * 4. Set Required Permissions:
 *    - Repository permissions:
 *      • Pull requests: Read (minimum)
 *      • Issues: Read (to read PR comments)
 *      • Contents: Read (if you need to access code)
 *      • Metadata: Read (always required)
 *
 * 5. Set environment variable:
 *    - NEXT_PUBLIC_GITHUB_APP_NAME: Your GitHub app name for mention detection
 *
 * 6. Save changes and install the app on target repositories
 *
 * This handler processes:
 * - PR actions: opened, closed, reopened, ready_for_review, converted_to_draft
 * - Issue actions: opened/labeled (issue automations, mirror intake),
 *   closed/unlabeled (withdraw a self-heal finding's fix readiness)
 * - Issue comments: Creates follow-up tasks when the app is mentioned in PR comments
 * - PR review comments: Creates follow-up tasks when the app is mentioned in PR review comments
 * - PR reviews: Creates follow-up tasks when the app is mentioned in PR reviews
 * - Check runs: Updates PR check status when checks are created, completed, or rerequested
 * - Check suites: Updates PR check status when check suites are completed or rerequested
 */

import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import {
  handlePullRequestStatusChange,
  handleIssueCommentEvent,
  handlePullRequestReviewCommentEvent,
  handlePullRequestReviewEvent,
  handleCheckRunEvent,
  handleCheckSuiteEvent,
  handlePullRequestUpdated,
  handleIssueEvent,
  handleSelfHealIssueReopened,
  handleSelfHealIssueUnready,
  handlePullRequestMirror,
  handlePullRequestReviewMirror,
  handleWorkflowRunEvent,
  handleIssueLabeledMirror,
} from "./handlers";
import { Webhooks } from "@octokit/webhooks";
import { env } from "@terragon/env/apps-www";
import { findWebhookSkip, isOnlyWebhookSkips } from "./webhook-skip";
import { handleSelfHealCiEvent } from "@/server-lib/audit/evaluate-fix-ci";
import { handleSelfHealPrClosed } from "@/server-lib/audit/fix-pr-lifecycle";
import {
  handleDeliveryCiEvent,
  handleDeliveryPullRequestEvent,
  handleDeliveryReviewEvent,
} from "@/server-lib/delivery/webhooks";
import { deferWebhookWork } from "./defer-webhook-work";
import { handleKnowledgePush } from "./knowledge-push";

/**
 * Whether the delivery carries a valid `x-hub-signature-256`. Anything that
 * cannot be verified is unauthenticated, never a server error: Octokit's
 * `verify` throws a TypeError (instead of returning false) when the signature
 * header or the body is empty, which used to surface as a 500 on an unsigned
 * probe.
 */
async function isSignedDelivery(
  webhooks: Webhooks,
  body: string,
  signature: string,
): Promise<boolean> {
  if (!signature || !body) {
    return false;
  }
  try {
    return await webhooks.verify(body, signature);
  } catch (error) {
    console.error("[github webhook] signature check failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function POST(request: NextRequest) {
  const webhooks = new Webhooks({
    secret: env.GITHUB_WEBHOOK_SECRET,
  });
  const [headersList, body] = await Promise.all([headers(), request.text()]);
  const signature = headersList.get("x-hub-signature-256") ?? "";
  const eventType = headersList.get("x-github-event") ?? "";
  const requestId = headersList.get("x-github-delivery") ?? "";
  webhooks.on(
    [
      "pull_request.opened",
      "pull_request.reopened",
      "pull_request.closed",
      "pull_request.ready_for_review",
      "pull_request.converted_to_draft",
    ],
    async ({ payload }) => {
      await handlePullRequestStatusChange(payload);
    },
  );
  webhooks.on(
    [
      "pull_request.opened",
      "pull_request.ready_for_review",
      "pull_request.synchronize",
    ],
    async ({ id, payload }) => {
      // #127: thread the webhook delivery id to the dispatch — it becomes the
      // run's idempotency identity under the supersedePolicy flag.
      await handlePullRequestUpdated(payload, id);
    },
  );
  // A retarget (base changed, e.g. a stacked PR's parent merged and GitHub
  // moved the child onto the parent's base) changes the diff without moving
  // the head: reviewed like a synchronize. A title/body edit (no
  // `changes.base`) is dropped inside the handler and triggers nothing.
  webhooks.on("pull_request.edited", async ({ id, payload }) => {
    await handlePullRequestUpdated(payload, id);
  });
  // Mirror-intake (pilot): event classes prod routes to a skill but the
  // chassis has no task-creation path for. Each creates an org-attributed shadow
  // task (see mirror-intake.ts).
  //
  // #447: the merged-PR mirror task stays awaited on pull_request.closed. An
  // unexpected failure there must still 500, because the red mark in GitHub's
  // delivery log is the operator's only signal to redeliver a lost merged-PR
  // audit until durable ingress (#448) exists. Its p50 (4.6s) is well inside
  // the 10s limit; a WebhookSkip still fast-acks with `skipped: true` (WI-8).
  webhooks.on(
    ["pull_request.review_requested", "pull_request.closed"],
    async ({ id, payload }) => {
      await handlePullRequestMirror(payload, id);
    },
  );
  // R5: a self-heal fix PR a person merged or closed. A sibling of the closed
  // handlers above: one DB lookup by (repo, pr_number), then the GitHub reads
  // of a merge. Observation only; never merges, never throws (its failures were
  // only ever logged), so #447 runs it after the 2xx at no loss of signal.
  webhooks.on("pull_request.closed", ({ id, payload }) => {
    deferWebhookWork({
      deliveryId: id,
      eventName: "pull_request.closed",
      label: "self-heal fix PR lifecycle",
      work: () => handleSelfHealPrClosed(payload),
    });
  });
  webhooks.on("pull_request_review.submitted", async ({ payload }) => {
    await handlePullRequestReviewMirror(payload);
  });
  // #509 delivery loop: siblings of the handlers above, one indexed lookup
  // each (only for automata/task-* heads), evaluation in waitUntil. Never throw.
  webhooks.on("pull_request_review.submitted", async ({ payload }) => {
    await handleDeliveryReviewEvent(payload);
  });
  webhooks.on(
    [
      "pull_request.synchronize",
      "pull_request.ready_for_review",
      "pull_request.converted_to_draft",
      "pull_request.closed",
      "pull_request.reopened",
    ],
    async ({ payload }) => {
      await handleDeliveryPullRequestEvent(payload);
    },
  );
  webhooks.on(
    ["check_suite.completed", "workflow_run.completed"],
    async ({ payload }) => {
      await handleDeliveryCiEvent(payload);
    },
  );
  webhooks.on("workflow_run.completed", async ({ payload }) => {
    await handleWorkflowRunEvent(payload);
  });
  webhooks.on("issues.labeled", async ({ payload }) => {
    await handleIssueLabeledMirror(payload);
  });
  webhooks.on("issue_comment.created", async ({ payload }) => {
    await handleIssueCommentEvent(payload);
  });
  webhooks.on("pull_request_review.submitted", async ({ payload }) => {
    await handlePullRequestReviewEvent(payload);
  });
  webhooks.on("pull_request_review_comment.created", async ({ payload }) => {
    await handlePullRequestReviewCommentEvent(payload);
  });
  webhooks.on(
    ["check_run.completed", "check_run.created", "check_run.rerequested"],
    async ({ payload }) => {
      await handleCheckRunEvent(payload);
    },
  );
  webhooks.on(
    ["check_suite.completed", "check_suite.rerequested"],
    async ({ payload }) => {
      await handleCheckSuiteEvent(payload);
    },
  );
  // GATE-01: CI completion on a self-heal draft's gated head. A sibling of the
  // check_suite / workflow_run handlers above: one DB lookup, evaluation in
  // waitUntil (and on the tick), no GitHub call here. Never throws.
  webhooks.on(
    ["check_suite.completed", "workflow_run.completed"],
    async ({ payload }) => {
      await handleSelfHealCiEvent(payload);
    },
  );
  webhooks.on(["issues.opened", "issues.labeled"], async ({ id, payload }) => {
    // #447: the automations run after the ack; the id tags their failure logs.
    await handleIssueEvent(payload, id);
  });
  // R7: a closed issue or a removed trigger label withdraws a self-heal
  // finding's readiness. DB-only, never throws.
  webhooks.on(["issues.closed", "issues.unlabeled"], async ({ payload }) => {
    await handleSelfHealIssueUnready(payload);
  });
  // A reopened issue (the audit reopens a regressed finding; its trigger
  // label is still on it, so no issues.labeled fires) restores the finding's
  // readiness. Audit-fix automations only; DB-only, never throws.
  webhooks.on("issues.reopened", async ({ payload }) => {
    await handleSelfHealIssueReopened(payload);
  });
  // Phase 13: a push to the default branch durably records a knowledge
  // reconcile intent BEFORE the ack (awaited, deliberately not deferred: a
  // deferred write could be lost with the isolate). A separate listener from
  // the PR mirror (D-02). handleKnowledgePush never throws; the extra
  // try/catch is defence in depth so a knowledge failure can never turn a
  // push delivery into a 500 (D-03).
  webhooks.on("push", async ({ id, payload }) => {
    try {
      await handleKnowledgePush(payload, id);
    } catch (error) {
      console.error("[github webhook] knowledge push listener failed", {
        deliveryId: id,
        error: error instanceof Error ? error.name : "UnknownError",
      });
    }
  });
  webhooks.onAny(({ name, payload }) => {
    const payloadInfo: string[] = [];
    if ("action" in payload) {
      payloadInfo.push(`action: ${payload.action}`);
    }
    if ("repository" in payload && payload.repository) {
      payloadInfo.push(`repository: ${payload.repository.full_name}`);
    }
    // Surface the installation id + account on EVERY delivery. This is how an
    // operator captures the installation id during pilot bring-up: the
    // id isn't obtainable via the user-token API, so we read it off the first
    // delivery, then bind it to the org (see deploy/PILOT-RUNBOOK.md). Account
    // login disambiguates which org the delivery belongs to.
    if ("installation" in payload && payload.installation) {
      payloadInfo.push(`installation.id: ${payload.installation.id}`);
    }
    const accountLogin =
      ("installation" in payload &&
        payload.installation &&
        "account" in payload.installation &&
        payload.installation.account &&
        "login" in payload.installation.account &&
        payload.installation.account.login) ||
      ("repository" in payload && payload.repository?.owner?.login) ||
      undefined;
    if (accountLogin) {
      payloadInfo.push(`account: ${accountLogin}`);
    }

    console.log("[github webhook] event received", name, ...payloadInfo);
  });
  webhooks.onError((error) => {
    // #134: a WebhookSkip is a business rejection; the catch below logs it as
    // "skipped" and answers 2xx, so it is not an error here either. A genuine
    // error from another hook of the same delivery is still logged.
    if (isOnlyWebhookSkips(error)) {
      return;
    }
    console.error("[github webhook] error", error);
  });
  if (!(await isSignedDelivery(webhooks, body, signature))) {
    return NextResponse.json(
      { success: false, error: "Invalid signature" },
      { status: 401 },
    );
  }
  try {
    await webhooks.receive({
      id: requestId,
      name: eventType as any,
      payload: JSON.parse(body),
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    // WI-8: a business rejection (app not installed, no mapped user, unmapped
    // installation, unconfigured repo) fast-acks 2xx with a structured skip log:
    // a redelivery would never help. Only genuine unexpected errors 5xx. GitHub
    // never retries a failed delivery on its own, so a 5xx is only a marker in
    // the delivery log that an operator can redeliver from (#447); durable
    // ingress is #448.
    const skip = findWebhookSkip(error);
    if (skip) {
      console.log("[github webhook] skipped", {
        deliveryId: requestId,
        eventType,
        category: skip.category,
        reason: skip.message,
        ...skip.detail,
      });
      return NextResponse.json({
        success: true,
        skipped: true,
        category: skip.category,
      });
    }
    console.error("[github webhook] error", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
