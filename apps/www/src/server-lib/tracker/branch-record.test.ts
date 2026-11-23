import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BRANCH_RECORD_DEADLINE_MS,
  findCarriedKeys,
  isBranchRecord,
  renderBranchRecord,
  renderBranchRecordComment,
  runBranchRecords,
  type BranchRecordCommentClient,
  type RunBranchRecordsInput,
} from "./branch-record";
import type { TrackerIssue } from "./tracker-types";

const REPO = "acme/frontend";
const PR_NUMBER = 20;
const PR_URL = `https://github.com/${REPO}/pull/${PR_NUMBER}`;
const SHA = "0123456789abcdef0123456789abcdef01234567";

function issue(key: string, comments: string[]): TrackerIssue {
  // Only the fields the module reads are meaningful here.
  return {
    key,
    comments: comments.map((text, index) => ({ id: `c${index}`, text })),
  } as unknown as TrackerIssue;
}

function mergeRecord(number: number, repo = REPO): string {
  return `PR merged: https://github.com/${repo}/pull/${number}\nStage: x.`;
}

function setup(
  issues: Record<string, TrackerIssue | Error>,
  overrides: Partial<RunBranchRecordsInput> = {},
) {
  const getIssue = vi.fn(async (key: string) => {
    const found = issues[key];
    if (found === undefined) throw new Error("not found");
    if (found instanceof Error) throw found;
    return found;
  });
  const addComment = vi.fn(async (_key: string, _text: string) => {});
  const upsertMarkerComment = vi.fn<
    BranchRecordCommentClient["upsertMarkerComment"]
  >(async () => "updated");
  const logger = { warn: vi.fn() };
  const input: RunBranchRecordsInput = {
    referencedKeys: Object.keys(issues),
    repoFullName: REPO,
    prNumber: PR_NUMBER,
    prUrl: PR_URL,
    baseBranch: "staging",
    mergeSha: SHA,
    live: true,
    tracker: { getIssue, addComment },
    comments: { upsertMarkerComment },
    logger,
    ...overrides,
  };
  return { input, getIssue, addComment, upsertMarkerComment, logger };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("renderBranchRecord / isBranchRecord", () => {
  it("carries the PR URL, the base branch and the full sha", () => {
    const text = renderBranchRecord({
      prUrl: PR_URL,
      baseBranch: "staging",
      mergeSha: SHA,
    });
    expect(text).toBe(
      `Branch record: ${PR_URL} carried this into \`staging\` at ${SHA}.`,
    );
    expect(isBranchRecord(text, PR_URL)).toBe(true);
  });

  it("matches the first line of a comment, not a pasted link", () => {
    expect(isBranchRecord(`see ${PR_URL}`, PR_URL)).toBe(false);
    expect(isBranchRecord(`note\nBranch record: ${PR_URL} x`, PR_URL)).toBe(
      true,
    );
  });

  it("does not match /pull/20 inside /pull/201", () => {
    expect(isBranchRecord(`Branch record: ${PR_URL}1 carried`, PR_URL)).toBe(
      false,
    );
  });

  it("sanitizes a hostile base branch", () => {
    const text = renderBranchRecord({
      prUrl: PR_URL,
      baseBranch: "re`lease\n**[x](http://e)** <b>@bob",
      mergeSha: SHA,
    });
    expect(text.split("\n")).toHaveLength(1);
    expect(text).not.toContain("<b>");
    expect(text).not.toContain("[x](");
    expect(text).not.toMatch(/@bob/);
    expect(text).toContain("carried this into `");
  });
});

describe("findCarriedKeys", () => {
  const find = (issues: Record<string, TrackerIssue | Error>) =>
    findCarriedKeys({
      referencedKeys: Object.keys(issues),
      repoFullName: REPO,
      prNumber: PR_NUMBER,
      tracker: {
        getIssue: async (key) => {
          const found = issues[key];
          if (found === undefined || found instanceof Error) {
            throw found ?? new Error("missing");
          }
          return found;
        },
      },
    });

  it("treats a key with a merge record of another PR of this repo as carried", async () => {
    const result = await find({
      "ACME-1": issue("ACME-1", [mergeRecord(10)]),
      "ACME-9": issue("ACME-9", ["just a comment"]),
    });
    expect(result.carried.map((c) => c.key)).toEqual(["ACME-1"]);
    expect(result.notCarried).toEqual(["ACME-9"]);
    expect(result.carried[0]?.comments).toHaveLength(1);
  });

  it("does not count a merge record from another repository", async () => {
    const result = await find({
      "ACME-1": issue("ACME-1", [mergeRecord(10, "acme/backend")]),
    });
    expect(result.carried).toEqual([]);
    expect(result.notCarried).toEqual(["ACME-1"]);
  });

  it("reads the whole PR number: /pull/1 is not /pull/10, and 10 is not 1", async () => {
    const result = await findCarriedKeys({
      referencedKeys: ["ACME-1"],
      repoFullName: REPO,
      prNumber: 1,
      tracker: {
        getIssue: async () => issue("ACME-1", [mergeRecord(10)]),
      },
    });
    expect(result.carried.map((c) => c.key)).toEqual(["ACME-1"]);
  });

  it("does not carry a key whose only merge record is this very PR", async () => {
    const result = await find({
      "ACME-1": issue("ACME-1", [mergeRecord(PR_NUMBER)]),
    });
    expect(result.carried).toEqual([]);
    expect(result.notCarried).toEqual(["ACME-1"]);
  });

  it("matches owner and repo case-insensitively", async () => {
    const result = await find({
      "ACME-1": issue("ACME-1", [mergeRecord(10, "ACME/Frontend")]),
    });
    expect(result.carried.map((c) => c.key)).toEqual(["ACME-1"]);
  });

  it("does not let '.' in the repo name act as a wildcard", async () => {
    const result = await findCarriedKeys({
      referencedKeys: ["ACME-1"],
      repoFullName: "acme/front.end",
      prNumber: PR_NUMBER,
      tracker: {
        getIssue: async () =>
          issue("ACME-1", [mergeRecord(10, "acme/frontXend")]),
      },
    });
    expect(result.carried).toEqual([]);
  });

  it("reports a rejected read as unreadable", async () => {
    const result = await find({
      "ACME-1": issue("ACME-1", [mergeRecord(10)]),
      "ACME-2": new Error("boom"),
    });
    expect(result.carried.map((c) => c.key)).toEqual(["ACME-1"]);
    expect(result.unreadable).toEqual(["ACME-2"]);
    expect(result.notCarried).toEqual([]);
  });
});

describe("renderBranchRecordComment", () => {
  const base = {
    prNumber: PR_NUMBER,
    baseBranch: "staging",
    mergeSha: SHA,
    carried: ["ACME-1"],
    written: [] as string[],
    skippedExisting: [] as string[],
    failed: [] as string[],
    notCarried: [] as string[],
    unreadable: [] as string[],
    live: true,
  };

  it("leads with the marker, header and a short-sha summary", () => {
    const body = renderBranchRecordComment({ ...base, written: ["ACME-1"] });
    const lines = body.split("\n");
    expect(lines[0]).toBe(`<!-- automata:pr-merged-audit:${PR_NUMBER} -->`);
    expect(lines[1]).toBe("## Post-merge ticket audit");
    expect(lines[3]).toContain(
      "this PR carried ACME-1 into `staging` at 0123456.",
    );
    expect(body).not.toContain(SHA);
    expect(body).toContain("Branch record on: ACME-1.");
  });

  it("lists failed keys as not recorded", () => {
    const body = renderBranchRecordComment({
      ...base,
      carried: ["ACME-1", "ACME-2"],
      written: ["ACME-1"],
      failed: ["ACME-2"],
    });
    expect(body).toContain("Not recorded (tracker write failed): ACME-2.");
  });

  it("says what would be recorded when writes are off", () => {
    const body = renderBranchRecordComment({ ...base, live: false });
    expect(body).toContain("Tracker writes are off");
    expect(body).toContain("would get a branch record: ACME-1.");
    expect(body).not.toContain("Branch record on:");
  });

  it("names untouched and unreadable keys", () => {
    const body = renderBranchRecordComment({
      ...base,
      written: ["ACME-1"],
      notCarried: ["ACME-9"],
      unreadable: ["ACME-7"],
    });
    expect(body).toContain(
      "Mentioned but not merged through this repository, so left untouched: ACME-9.",
    );
    expect(body).toContain(
      "Could not be read from the tracker, so left untouched: ACME-7.",
    );
  });
});

describe("runBranchRecords", () => {
  it("AC-1: writes one record on the carried key and none on the other", async () => {
    const { input, addComment, upsertMarkerComment } = setup({
      "ACME-1": issue("ACME-1", [mergeRecord(10)]),
      "ACME-9": issue("ACME-9", ["nothing here"]),
    });
    const result = await runBranchRecords(input);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment).toHaveBeenCalledWith(
      "ACME-1",
      renderBranchRecord({
        prUrl: PR_URL,
        baseBranch: "staging",
        mergeSha: SHA,
      }),
    );
    expect(result).toMatchObject({
      outcome: "processed",
      carried: ["ACME-1"],
      written: ["ACME-1"],
      notCarried: ["ACME-9"],
      live: true,
      comment: "updated",
    });
    const [, body] = upsertMarkerComment.mock.calls[0] ?? [];
    expect(body).toContain("ACME-1");
  });

  it("AC-2: an existing branch record means no write", async () => {
    const existing = renderBranchRecord({
      prUrl: PR_URL,
      baseBranch: "staging",
      mergeSha: SHA,
    });
    expect(existing).toContain(PR_URL);
    expect(existing).toContain("`staging`");
    expect(existing).toContain(SHA);
    const { input, addComment } = setup({
      "ACME-1": issue("ACME-1", [mergeRecord(10), existing]),
    });
    const result = await runBranchRecords(input);
    expect(addComment).not.toHaveBeenCalled();
    expect(result.skippedExisting).toEqual(["ACME-1"]);
    expect(result.written).toEqual([]);
  });

  it("AC-4: with writes off, nothing is written and the PR comment says so", async () => {
    const { input, addComment, upsertMarkerComment } = setup(
      { "ACME-1": issue("ACME-1", [mergeRecord(10)]) },
      { live: false },
    );
    const result = await runBranchRecords(input);
    expect(addComment).not.toHaveBeenCalled();
    expect(result.live).toBe(false);
    expect(result.carried).toEqual(["ACME-1"]);
    const [, body] = upsertMarkerComment.mock.calls[0] ?? [];
    expect(body).toContain("would get a branch record");
  });

  it("AC-6: upserts the PR marker comment once, in replace-branch-record mode", async () => {
    const { input, upsertMarkerComment } = setup({
      "ACME-1": issue("ACME-1", [mergeRecord(10)]),
      "ACME-2": issue("ACME-2", [mergeRecord(11)]),
    });
    await runBranchRecords(input);
    expect(upsertMarkerComment).toHaveBeenCalledTimes(1);
    const [marker, body, mode] = upsertMarkerComment.mock.calls[0] ?? [];
    expect(marker).toBe(`<!-- automata:pr-merged-audit:${PR_NUMBER} -->`);
    expect(mode).toBe("replace-branch-record");
    expect(body).toContain("ACME-1, ACME-2");
  });

  it("with no carried key, writes nothing and posts no PR comment", async () => {
    const { input, addComment, upsertMarkerComment } = setup({
      "ACME-9": issue("ACME-9", ["nothing here"]),
    });
    const result = await runBranchRecords(input);
    expect(result.outcome).toBe("none_carried");
    expect(result.notCarried).toEqual(["ACME-9"]);
    expect(addComment).not.toHaveBeenCalled();
    expect(upsertMarkerComment).not.toHaveBeenCalled();
  });

  it("reports an unreadable key and still records the others", async () => {
    const { input, addComment, upsertMarkerComment } = setup({
      "ACME-1": issue("ACME-1", [mergeRecord(10)]),
      "ACME-2": new Error("tracker down"),
    });
    const result = await runBranchRecords(input);
    expect(result.unreadable).toEqual(["ACME-2"]);
    expect(addComment).toHaveBeenCalledTimes(1);
    const [, body] = upsertMarkerComment.mock.calls[0] ?? [];
    expect(body).toContain("Could not be read from the tracker");
  });

  it("lists a failed write and keeps going", async () => {
    const { input, addComment, upsertMarkerComment } = setup({
      "ACME-1": issue("ACME-1", [mergeRecord(10)]),
      "ACME-2": issue("ACME-2", [mergeRecord(11)]),
    });
    addComment.mockImplementation(async (key) => {
      if (key === "ACME-2") throw new Error("write failed");
    });
    const result = await runBranchRecords(input);
    expect(result.written).toEqual(["ACME-1"]);
    expect(result.failed).toEqual(["ACME-2"]);
    const [, body] = upsertMarkerComment.mock.calls[0] ?? [];
    expect(body).toContain("Not recorded (tracker write failed): ACME-2.");
  });

  it("sanitizes the base branch on the ticket and on the PR", async () => {
    const { input, addComment, upsertMarkerComment } = setup(
      { "ACME-1": issue("ACME-1", [mergeRecord(10)]) },
      { baseBranch: "rel`ease **x** <i>" },
    );
    await runBranchRecords(input);
    const ticketText = addComment.mock.calls[0]?.[1] ?? "";
    const prBody = upsertMarkerComment.mock.calls[0]?.[1] ?? "";
    for (const text of [ticketText, prBody]) {
      expect(text).not.toContain("<i>");
      expect(text).toContain("`rel'ease **x** &lt;i>`");
    }
  });

  it("never throws when the PR comment write fails", async () => {
    const { input, upsertMarkerComment, logger } = setup({
      "ACME-1": issue("ACME-1", [mergeRecord(10)]),
    });
    upsertMarkerComment.mockRejectedValue(new Error("github down"));
    const result = await runBranchRecords(input);
    expect(result.outcome).toBe("error");
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("never throws when the deadline passes", async () => {
    vi.useFakeTimers();
    const { input, logger } = setup({ "ACME-1": issue("ACME-1", []) });
    input.tracker = {
      getIssue: () => new Promise<TrackerIssue>(() => {}),
      addComment: async () => {},
    };
    const running = runBranchRecords(input);
    await vi.advanceTimersByTimeAsync(BRANCH_RECORD_DEADLINE_MS + 1);
    const result = await running;
    expect(result.outcome).toBe("error");
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
