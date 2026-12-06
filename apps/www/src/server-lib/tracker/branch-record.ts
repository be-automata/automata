import { withTimeout } from "@/lib/with-timeout";

import type {
  AuditCommentClient,
  MarkerCommentResult,
  MergeAuditLogger,
} from "./execute-merge-audit";
import { escapeRegExp } from "./extract-ticket-keys";
import {
  BRANCH_RECORD_SUMMARY_PREFIX,
  inlineCode,
  mergeAuditMarker,
  mergedPrNumberOf,
  sanitizeInline,
} from "./merge-audit";
import type { TrackerClient, TrackerComment } from "./tracker-types";

/** First line of the record left on a carried ticket — see `isBranchRecord`. */
export const BRANCH_RECORD_PREFIX = "Branch record: ";

/**
 * Overall budget for one run: Cloudflare keeps deferred work alive ~30s.
 * `withTimeout` only stops WAITING: it does not cancel in-flight tracker
 * writes, which may still land after the run reports "error". `execute`
 * therefore checks the deadline again before the PR comment.
 */
export const BRANCH_RECORD_DEADLINE_MS = 20_000;

const SHORT_SHA_LENGTH = 7;
const BASE_BRANCH_MAX_LENGTH = 100;

export interface CarriedKey {
  key: string;
  /** Kept so the idempotency check needs no second tracker read. */
  comments: TrackerComment[];
}

export interface CarriedKeys {
  carried: CarriedKey[];
  notCarried: string[];
  unreadable: string[];
}

function branchLabel(baseBranch: string): string {
  // inlineCode sanitizes once; sanitizing first would escape `\[` twice.
  return inlineCode(baseBranch, BASE_BRANCH_MAX_LENGTH);
}

/** The first-line text written on a carried ticket. */
export function renderBranchRecord({
  prUrl,
  baseBranch,
  mergeSha,
}: {
  prUrl: string;
  baseBranch: string;
  mergeSha: string;
}): string {
  return `${BRANCH_RECORD_PREFIX}${prUrl} carried this into ${branchLabel(baseBranch)} at ${mergeSha}.`;
}

/**
 * True when a ticket comment is THIS feature's branch record for the PR.
 * Same shape as `isMergeRecord`: the bot's own first line, and `(?!\d)` keeps
 * `/pull/41` from matching inside `/pull/412`.
 */
export function isBranchRecord(commentText: string, prUrl: string): boolean {
  return new RegExp(
    `(?:^|\\n)${escapeRegExp(BRANCH_RECORD_PREFIX + prUrl)}(?!\\d)`,
  ).test(commentText);
}

/**
 * Splits the keys a PR only mentions into those its tracker proves were
 * merged through this repository (a `PR merged:` record for another PR of
 * the same repo) and the rest. Pure apart from the injected reads.
 */
export async function findCarriedKeys({
  referencedKeys,
  prNumber,
  prUrl,
  tracker,
}: {
  referencedKeys: readonly string[];
  prNumber: number;
  /** The merged PR's URL: its host and repository say which records count. */
  prUrl: string;
  tracker: Pick<TrackerClient, "getIssue">;
}): Promise<CarriedKeys> {
  const repoBaseUrl = prUrl.replace(/\/pull\/\d+$/, "");
  const settled = await Promise.allSettled(
    referencedKeys.map((key) => tracker.getIssue(key)),
  );
  const result: CarriedKeys = { carried: [], notCarried: [], unreadable: [] };
  settled.forEach((read, index) => {
    const key = referencedKeys[index];
    if (key === undefined) return;
    if (read.status === "rejected") {
      result.unreadable.push(key);
      return;
    }
    const comments = read.value.comments;
    const isCarried = comments.some((comment) =>
      mergedPrNumberOf(comment.text, repoBaseUrl).some(
        (number) => number !== prNumber,
      ),
    );
    if (isCarried) result.carried.push({ key, comments });
    else result.notCarried.push(key);
  });
  return result;
}

function list(keys: readonly string[]): string {
  return keys.map((key) => sanitizeInline(key, 40)).join(", ");
}

/** The PR marker comment that replaces the no-ticket notice. */
export function renderBranchRecordComment({
  prNumber,
  baseBranch,
  mergeSha,
  carried,
  written,
  skippedExisting,
  failed,
  notCarried,
  unreadable,
  live,
}: {
  prNumber: number;
  baseBranch: string;
  mergeSha: string;
  carried: readonly string[];
  written: readonly string[];
  skippedExisting: readonly string[];
  failed: readonly string[];
  notCarried: readonly string[];
  unreadable: readonly string[];
  live: boolean;
}): string {
  const lines = [
    mergeAuditMarker(prNumber),
    "## Post-merge ticket audit",
    "",
    `${BRANCH_RECORD_SUMMARY_PREFIX} this PR carried ${list(carried)} into ${branchLabel(baseBranch)} at ${mergeSha.slice(0, SHORT_SHA_LENGTH)}.`,
  ];
  if (live) {
    const recorded = [...written, ...skippedExisting];
    if (recorded.length > 0) {
      lines.push("", `Branch record on: ${list(recorded)}.`);
    }
    if (failed.length > 0) {
      lines.push(
        "",
        `Not recorded (tracker write failed): ${list(failed)}. Redeliver the merge event to retry.`,
      );
    }
  } else {
    const wouldWrite = carried.filter((key) => !skippedExisting.includes(key));
    lines.push(
      "",
      `Tracker writes are off (\`AUTOMATA_TRACKER_WRITES\`), so nothing was written.${
        wouldWrite.length > 0
          ? ` With them on, these tickets would get a branch record: ${list(wouldWrite)}.`
          : ""
      }`,
    );
    if (skippedExisting.length > 0) {
      lines.push("", `Already recorded: ${list(skippedExisting)}.`);
    }
  }
  if (notCarried.length > 0) {
    lines.push(
      "",
      `Mentioned but not merged through this repository, so left untouched: ${list(notCarried)}.`,
    );
  }
  if (unreadable.length > 0) {
    lines.push(
      "",
      `Could not be read from the tracker, so not checked yet (redelivering this webhook retries them): ${list(unreadable)}.`,
    );
  }
  return lines.join("\n");
}

export type BranchRecordOutcome =
  | "none_carried"
  | "processed"
  /** The run threw or outlived its deadline; nothing further was attempted. */
  | "error";

export interface BranchRecordResult {
  outcome: BranchRecordOutcome;
  carried: string[];
  written: string[];
  skippedExisting: string[];
  failed: string[];
  notCarried: string[];
  unreadable: string[];
  live: boolean;
  /** Null when the PR comment was not posted: see `commentError`. */
  comment: MarkerCommentResult | null;
  /** Why `comment` is null on a "processed" run; the tracker counts still hold. */
  commentError: "failed" | "deadline_passed" | null;
}

function emptyResult(
  outcome: BranchRecordOutcome,
  live: boolean,
): BranchRecordResult {
  return {
    outcome,
    carried: [],
    written: [],
    skippedExisting: [],
    failed: [],
    notCarried: [],
    unreadable: [],
    live,
    comment: null,
    commentError: null,
  };
}

export interface RunBranchRecordsInput {
  referencedKeys: readonly string[];
  repoFullName: string;
  prNumber: number;
  prUrl: string;
  baseBranch: string;
  mergeSha: string;
  live: boolean;
  tracker: Pick<TrackerClient, "getIssue" | "addComment">;
  comments: AuditCommentClient;
  logger: Pick<MergeAuditLogger, "warn">;
}

async function execute(
  input: RunBranchRecordsInput,
  deadlineAt: number,
): Promise<BranchRecordResult> {
  const { prNumber, prUrl, baseBranch, mergeSha, live, tracker } = input;
  const found = await findCarriedKeys({
    referencedKeys: input.referencedKeys,
    prNumber,
    prUrl,
    tracker,
  });
  if (found.carried.length === 0) {
    return {
      ...emptyResult("none_carried", live),
      notCarried: found.notCarried,
      unreadable: found.unreadable,
    };
  }

  // One pass, in carried order: every list below keeps that order.
  const skippedExisting: string[] = [];
  const pending: string[] = [];
  for (const { key, comments } of found.carried) {
    if (comments.some((comment) => isBranchRecord(comment.text, prUrl))) {
      skippedExisting.push(key);
    } else {
      pending.push(key);
    }
  }
  const written: string[] = [];
  const failed: string[] = [];
  if (live) {
    const text = renderBranchRecord({ prUrl, baseBranch, mergeSha });
    const writes = await Promise.allSettled(
      pending.map((key) => tracker.addComment(key, text)),
    );
    writes.forEach((write, index) => {
      const key = pending[index];
      if (key === undefined) return;
      if (write.status === "fulfilled") written.push(key);
      else failed.push(key);
    });
  }

  const carried = found.carried.map(({ key }) => key);
  const result: BranchRecordResult = {
    outcome: "processed",
    carried,
    written,
    skippedExisting,
    failed,
    notCarried: found.notCarried,
    unreadable: found.unreadable,
    live,
    comment: null,
    commentError: null,
  };
  // The run may already have been reported as timed out (withTimeout does not
  // cancel this function); a comment now would describe a run nobody awaits.
  if (Date.now() >= deadlineAt) {
    input.logger.warn("branch record comment skipped: deadline passed", {
      prNumber,
    });
    return { ...result, commentError: "deadline_passed" };
  }
  try {
    result.comment = await input.comments.upsertMarkerComment(
      mergeAuditMarker(prNumber),
      renderBranchRecordComment({
        prNumber,
        baseBranch,
        mergeSha,
        carried,
        written,
        skippedExisting,
        failed,
        notCarried: found.notCarried,
        unreadable: found.unreadable,
        live,
      }),
      "replace-branch-record",
    );
  } catch (error) {
    input.logger.warn("branch record comment failed", {
      prNumber,
      reason: error instanceof Error ? error.name : "unknown",
    });
    result.commentError = "failed";
  }
  return result;
}

/**
 * S1 of #762: leaves a neutral branch record on each ticket a promotion PR
 * carries, then replaces the PR's no-ticket notice with a summary. Never
 * throws: a failure is logged (no PR text) and reported as outcome "error".
 *
 * Idempotent across SEQUENTIAL redeliveries (the second run lists the first
 * run's records and skips them), not across concurrent ones: it is
 * list-then-write with no lock, so two overlapping deliveries can both write.
 */
export async function runBranchRecords(
  input: RunBranchRecordsInput,
): Promise<BranchRecordResult> {
  try {
    return await withTimeout(
      execute(input, Date.now() + BRANCH_RECORD_DEADLINE_MS),
      BRANCH_RECORD_DEADLINE_MS,
    );
  } catch (error) {
    input.logger.warn("branch records failed", {
      repoFullName: input.repoFullName,
      prNumber: input.prNumber,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return emptyResult("error", input.live);
  }
}
