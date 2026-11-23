import { withTimeout } from "@/lib/with-timeout";

import type {
  MarkerCommentResult,
  MergeAuditLogger,
} from "./execute-merge-audit";
import { escapeRegExp } from "./extract-ticket-keys";
import {
  BRANCH_RECORD_SUMMARY_PREFIX,
  inlineCode,
  mergeAuditMarker,
  sanitizeInline,
} from "./merge-audit";
import type { TrackerClient, TrackerComment } from "./tracker-types";

/** First line of the record left on a carried ticket — see `isBranchRecord`. */
export const BRANCH_RECORD_PREFIX = "Branch record: ";

/** Overall budget for one run: Cloudflare keeps deferred work alive ~30s. */
export const BRANCH_RECORD_DEADLINE_MS = 20_000;

const SHORT_SHA_LENGTH = 7;
const BASE_BRANCH_MAX_LENGTH = 100;

/** The one GitHub write S1 performs: replace the PR's marker comment. */
export interface BranchRecordCommentClient {
  upsertMarkerComment(
    marker: string,
    body: string,
    mode: "replace-branch-record",
  ): Promise<MarkerCommentResult>;
}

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
  return inlineCode(sanitizeInline(baseBranch, BASE_BRANCH_MAX_LENGTH));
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
  repoFullName,
  prNumber,
  tracker,
}: {
  referencedKeys: readonly string[];
  repoFullName: string;
  prNumber: number;
  tracker: Pick<TrackerClient, "getIssue">;
}): Promise<CarriedKeys> {
  const mergeRecord = new RegExp(
    `(?:^|\\n)PR merged: https://github\\.com/${escapeRegExp(repoFullName)}/pull/(\\d+)(?!\\d)`,
    "i",
  );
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
    const isCarried = comments.some((comment) => {
      const match = mergeRecord.exec(comment.text);
      return match !== null && Number(match[1]) !== prNumber;
    });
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
      lines.push("", `Not recorded (tracker write failed): ${list(failed)}.`);
    }
  } else {
    lines.push(
      "",
      `Tracker writes are off (\`AUTOMATA_TRACKER_WRITES\`), so nothing was written. With them on, these tickets would get a branch record: ${list(carried)}.`,
    );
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
      `Could not be read from the tracker, so left untouched: ${list(unreadable)}.`,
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
  comment: MarkerCommentResult | null;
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
  comments: BranchRecordCommentClient;
  logger: Pick<MergeAuditLogger, "warn">;
}

async function execute(
  input: RunBranchRecordsInput,
): Promise<BranchRecordResult> {
  const { prNumber, prUrl, baseBranch, mergeSha, live, tracker } = input;
  const found = await findCarriedKeys({
    referencedKeys: input.referencedKeys,
    repoFullName: input.repoFullName,
    prNumber,
    tracker,
  });
  if (found.carried.length === 0) {
    return {
      ...emptyResult("none_carried", live),
      notCarried: found.notCarried,
      unreadable: found.unreadable,
    };
  }

  const written: string[] = [];
  const skippedExisting: string[] = [];
  const failed: string[] = [];
  if (live) {
    const text = renderBranchRecord({ prUrl, baseBranch, mergeSha });
    const pending = found.carried.filter(({ key, comments }) => {
      if (comments.some((comment) => isBranchRecord(comment.text, prUrl))) {
        skippedExisting.push(key);
        return false;
      }
      return true;
    });
    const writes = await Promise.allSettled(
      pending.map(({ key }) => tracker.addComment(key, text)),
    );
    writes.forEach((write, index) => {
      const key = pending[index]?.key;
      if (key === undefined) return;
      if (write.status === "fulfilled") written.push(key);
      else failed.push(key);
    });
  }

  const carried = found.carried.map(({ key }) => key);
  const body = renderBranchRecordComment({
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
  });
  const comment = await input.comments.upsertMarkerComment(
    mergeAuditMarker(prNumber),
    body,
    "replace-branch-record",
  );
  return {
    outcome: "processed",
    carried,
    written,
    skippedExisting,
    failed,
    notCarried: found.notCarried,
    unreadable: found.unreadable,
    live,
    comment,
  };
}

/**
 * S1 of #762: leaves a neutral branch record on each ticket a promotion PR
 * carries, then replaces the PR's no-ticket notice with a summary. Never
 * throws: a failure is logged (no PR text) and reported as outcome "error".
 */
export async function runBranchRecords(
  input: RunBranchRecordsInput,
): Promise<BranchRecordResult> {
  try {
    return await withTimeout(execute(input), BRANCH_RECORD_DEADLINE_MS);
  } catch (error) {
    input.logger.warn("branch records failed", {
      prNumber: input.prNumber,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return emptyResult("error", input.live);
  }
}
