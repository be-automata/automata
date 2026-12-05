import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getOctokitForApp } from "@/lib/github";
import { resolveBotLogin } from "@/server-lib/review/bot-login";

import {
  createAuditCommentClient,
  runMergeAuditAtFinish,
} from "./merge-audit-finish";
import { resolveTrackerConfig, type TrackerConfig } from "./tracker-config";
import {
  BRANCH_RECORD_SUMMARY_PREFIX,
  isReplaceableAuditNotice,
  renderNoTicketNotice,
  renderNoticeComment,
  renderProviderAuditNotice,
  renderUnusableAuditNotice,
} from "./merge-audit";

// `@/lib/github` is already mocked by the global test setup: getOctokitForApp
// is a vi.fn(), parseRepoFullName is the real one.

vi.mock("./tracker-config", () => ({
  resolveTrackerConfig: vi.fn().mockResolvedValue(null),
}));

const MARKER = "<!-- automata:pr-merged-audit:7 -->";
const BOT = "test-app[bot]";

function fakeOctokit(
  existing: Array<{ id: number; login: string | null; body: string }>,
) {
  const listComments = vi.fn();
  const octokit = {
    paginate: vi.fn(async () =>
      existing.map((comment) => ({
        id: comment.id,
        body: comment.body,
        user: comment.login === null ? null : { login: comment.login },
      })),
    ),
    rest: {
      issues: {
        listComments,
        createComment: vi.fn(async () => ({})),
        updateComment: vi.fn(async () => ({})),
      },
    },
  };
  return octokit;
}

function client(octokit: ReturnType<typeof fakeOctokit>, since?: string) {
  return createAuditCommentClient({
    // Structural fake: only the three calls the client makes are implemented.
    octokit: octokit as unknown as Parameters<
      typeof createAuditCommentClient
    >[0]["octokit"],
    owner: "acme-inc",
    repo: "acme-core",
    prNumber: 7,
    botLogin: BOT,
    since,
  });
}

describe("createAuditCommentClient.upsertMarkerComment", () => {
  it("creates the comment when the bot has none", async () => {
    const octokit = fakeOctokit([{ id: 1, login: "octocat", body: "LGTM" }]);
    await client(octokit).upsertMarkerComment(
      MARKER,
      `${MARKER}\nbody`,
      "replace",
    );

    expect(octokit.rest.issues.createComment).toHaveBeenCalledWith({
      owner: "acme-inc",
      repo: "acme-core",
      issue_number: 7,
      body: `${MARKER}\nbody`,
    });
    expect(octokit.rest.issues.updateComment).not.toHaveBeenCalled();
  });

  it("updates the bot's own marker comment in place", async () => {
    const octokit = fakeOctokit([
      { id: 1, login: "octocat", body: "LGTM" },
      { id: 2, login: BOT, body: `${MARKER}\nold` },
    ]);
    await client(octokit).upsertMarkerComment(
      MARKER,
      `${MARKER}\nnew`,
      "replace",
    );

    expect(octokit.rest.issues.updateComment).toHaveBeenCalledWith({
      owner: "acme-inc",
      repo: "acme-core",
      comment_id: 2,
      body: `${MARKER}\nnew`,
    });
    expect(octokit.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it("ignores a marker planted in someone else's comment", async () => {
    // The App cannot edit another user's comment; matching on the marker alone
    // would make every audit fail on a PR where it was pasted.
    const octokit = fakeOctokit([
      { id: 5, login: "mallory", body: `${MARKER}\nfake audit` },
      { id: 6, login: null, body: MARKER },
    ]);
    await client(octokit).upsertMarkerComment(
      MARKER,
      `${MARKER}\nreal`,
      "replace",
    );

    expect(octokit.rest.issues.updateComment).not.toHaveBeenCalled();
    expect(octokit.rest.issues.createComment).toHaveBeenCalledTimes(1);
  });

  it("does not treat the bot's other comments as the audit", async () => {
    const octokit = fakeOctokit([
      {
        id: 9,
        login: BOT,
        body: "<!-- automata:pr-merged-audit:70 -->\nother PR marker",
      },
    ]);
    await client(octokit).upsertMarkerComment(
      MARKER,
      `${MARKER}\nbody`,
      "replace",
    );
    expect(octokit.rest.issues.createComment).toHaveBeenCalledTimes(1);
  });

  it("create-only leaves an existing bot comment untouched and posts nothing", async () => {
    const octokit = fakeOctokit([
      { id: 2, login: BOT, body: `${MARKER}\naudit` },
    ]);
    await client(octokit).upsertMarkerComment(
      MARKER,
      `${MARKER}\nnotice`,
      "create-only",
    );
    expect(octokit.rest.issues.updateComment).not.toHaveBeenCalled();
    expect(octokit.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it("reports what it did, so a kept comment is distinguishable from a new one", async () => {
    const empty = fakeOctokit([]);
    expect(
      await client(empty).upsertMarkerComment(MARKER, MARKER, "create-only"),
    ).toBe("created");

    const existing = [{ id: 2, login: BOT, body: `${MARKER}\naudit` }];
    expect(
      await client(fakeOctokit(existing)).upsertMarkerComment(
        MARKER,
        MARKER,
        "create-only",
      ),
    ).toBe("kept_existing");
    expect(
      await client(fakeOctokit(existing)).upsertMarkerComment(
        MARKER,
        MARKER,
        "replace",
      ),
    ).toBe("updated");
  });

  it("lists only comments since the merge", async () => {
    const octokit = fakeOctokit([]);
    await client(octokit, "2026-10-01T10:00:00Z").upsertMarkerComment(
      MARKER,
      MARKER,
      "replace",
    );
    expect(octokit.paginate).toHaveBeenCalledWith(
      octokit.rest.issues.listComments,
      expect.objectContaining({ since: "2026-10-01T10:00:00Z" }),
    );
  });

  it("create-only still creates the first comment", async () => {
    const octokit = fakeOctokit([]);
    await client(octokit).upsertMarkerComment(
      MARKER,
      `${MARKER}\nnotice`,
      "create-only",
    );
    expect(octokit.rest.issues.createComment).toHaveBeenCalledTimes(1);
  });
});

describe("runMergeAuditAtFinish", () => {
  beforeEach(() => vi.clearAllMocks());

  const base = {
    db: {} as Parameters<typeof runMergeAuditAtFinish>[0]["db"],
    userId: "u1",
    organizationId: "o1",
    repoFullName: "acme-inc/acme-core",
    prNumber: 7,
    terminalText: "",
    botLogin: BOT,
  };

  function prResponse(merged: boolean) {
    return {
      data: {
        merged,
        title: "feat(ACME-1): x",
        body: "",
        head: { ref: "ACME-1-x" },
        html_url: "https://github.com/acme-inc/acme-core/pull/7",
        merged_by: { login: "octocat" },
      },
    };
  }

  it("never touches a ticket or the PR for a pull request that is not merged", async () => {
    const octokit = fakeOctokit([]);
    const get = vi.fn(async () => prResponse(false));
    vi.mocked(getOctokitForApp).mockResolvedValue({
      ...octokit,
      rest: { ...octokit.rest, pulls: { get } },
    } as unknown as Awaited<ReturnType<typeof getOctokitForApp>>);

    const outcome = await runMergeAuditAtFinish(base);

    expect(outcome).toEqual({ outcome: "skipped_not_merged" });
    expect(resolveTrackerConfig).not.toHaveBeenCalled();
    expect(octokit.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it("an invalid tracker URL reads as unconfigured and is reported on the PR, not thrown", async () => {
    const octokit = fakeOctokit([]);
    vi.mocked(getOctokitForApp).mockResolvedValue({
      ...octokit,
      rest: {
        ...octokit.rest,
        pulls: { get: vi.fn(async () => prResponse(true)) },
      },
    } as unknown as Awaited<ReturnType<typeof getOctokitForApp>>);
    vi.mocked(resolveTrackerConfig).mockRejectedValueOnce(
      new Error("tracker base URL must use https"),
    );

    const outcome = await runMergeAuditAtFinish(base);

    expect(outcome).toEqual({ outcome: "tracker_unconfigured" });
    expect(octokit.rest.issues.createComment).toHaveBeenCalledTimes(1);
  });
});

describe("createAuditCommentClient — replace-notice (#441)", () => {
  // Card: protects=a provider notice corrects ONLY a run-failure notice and
  // never a posted audit; fails_when=a real audit comment is overwritten, or
  // the generic notice is left beside a second comment; no_claim=the notice
  // wording (execute-merge-audit suite).
  it("updates a run-failure notice in place and keeps a posted audit", async () => {
    const generic = renderNoticeComment(
      7,
      renderUnusableAuditNotice(["ACME-1"]),
    );
    expect(isReplaceableAuditNotice(generic)).toBe(true);
    const providerNotice = renderNoticeComment(
      7,
      renderProviderAuditNotice(["ACME-1"], { kind: "credit_exhausted" }),
    );
    expect(isReplaceableAuditNotice(providerNotice)).toBe(true);

    const onNotice = fakeOctokit([{ id: 2, login: BOT, body: generic }]);
    expect(
      await client(onNotice).upsertMarkerComment(
        MARKER,
        providerNotice,
        "replace-notice",
      ),
    ).toBe("updated");
    expect(onNotice.rest.issues.updateComment).toHaveBeenCalledWith(
      expect.objectContaining({ comment_id: 2, body: providerNotice }),
    );
    expect(onNotice.rest.issues.createComment).not.toHaveBeenCalled();

    const audit = `${MARKER}\n## Post-merge ticket audit\n\n### ACME-1\nAC-1 met. The audit run for ACME-1 could not run. (quoted)`;
    expect(isReplaceableAuditNotice(audit)).toBe(false);
    const onAudit = fakeOctokit([{ id: 3, login: BOT, body: audit }]);
    expect(
      await client(onAudit).upsertMarkerComment(
        MARKER,
        providerNotice,
        "replace-notice",
      ),
    ).toBe("kept_existing");
    expect(onAudit.rest.issues.updateComment).not.toHaveBeenCalled();
    expect(onAudit.rest.issues.createComment).not.toHaveBeenCalled();
  });
});

describe("createAuditCommentClient — replace-branch-record (#762 S1)", () => {
  // Card: protects=the branch-record comment replaces only the no-ticket
  // notice or an older summary; fails_when=a full audit or a human comment is
  // overwritten, or an identical body is re-posted; no_claim=the summary text.
  const record = (summary: string) =>
    renderNoticeComment(7, `${BRANCH_RECORD_SUMMARY_PREFIX} ${summary}`);
  const noTicket = renderNoticeComment(
    7,
    renderNoTicketNotice({
      referencedKeys: ["ACME-1", "ACME-2"],
      projects: [],
    }),
  );
  const run = (
    existing: Array<{ id: number; login: string | null; body: string }>,
    body: string,
  ) => {
    const octokit = fakeOctokit(existing);
    return {
      octokit,
      result: client(octokit).upsertMarkerComment(
        MARKER,
        body,
        "replace-branch-record",
      ),
    };
  };

  it("replaces a no-ticket notice", async () => {
    const next = record("2 recorded");
    const { octokit, result } = run(
      [{ id: 2, login: BOT, body: noTicket }],
      next,
    );
    expect(await result).toBe("updated");
    expect(octokit.rest.issues.updateComment).toHaveBeenCalledWith(
      expect.objectContaining({ comment_id: 2, body: next }),
    );
  });

  it("replaces an older branch-record summary", async () => {
    const { octokit, result } = run(
      [{ id: 4, login: BOT, body: record("1 recorded") }],
      record("2 recorded"),
    );
    expect(await result).toBe("updated");
    expect(octokit.rest.issues.updateComment).toHaveBeenCalledTimes(1);
  });

  it("keeps an identical body without an update call", async () => {
    const same = record("2 recorded");
    const { octokit, result } = run([{ id: 5, login: BOT, body: same }], same);
    expect(await result).toBe("kept_existing");
    expect(octokit.rest.issues.updateComment).not.toHaveBeenCalled();
    expect(octokit.rest.issues.createComment).not.toHaveBeenCalled();
  });

  it("keeps a full audit", async () => {
    const audit = `${MARKER}\n## Post-merge ticket audit\n\n### ACME-1\nAC-1 met.`;
    const { octokit, result } = run(
      [{ id: 6, login: BOT, body: audit }],
      record("2 recorded"),
    );
    expect(await result).toBe("kept_existing");
    expect(octokit.rest.issues.updateComment).not.toHaveBeenCalled();
  });

  it("creates when there is no own comment", async () => {
    const { octokit, result } = run([], record("2 recorded"));
    expect(await result).toBe("created");
    expect(octokit.rest.issues.createComment).toHaveBeenCalledTimes(1);
  });

  it("ignores a marker comment that is not the bot's", async () => {
    const { octokit, result } = run(
      [{ id: 7, login: "someone", body: noTicket }],
      record("2 recorded"),
    );
    expect(await result).toBe("created");
    expect(octokit.rest.issues.updateComment).not.toHaveBeenCalled();
  });
});

describe("runBranchRecordsForMergedPr (#762 S1)", () => {
  const PR_URL = "https://github.com/acme-inc/acme-core/pull/7";
  const config = { writes: "live" } as unknown as TrackerConfig;

  // The global test setup already loads merge-audit-finish with the real
  // tracker client, so the module graph is reset to mock it for this suite.
  const createTrackerClient = vi.fn();
  let runBranchRecordsForMergedPr: typeof import("./merge-audit-finish").runBranchRecordsForMergedPr;
  let getOctokit: typeof getOctokitForApp;

  beforeEach(async () => {
    vi.resetModules();
    createTrackerClient.mockReset();
    vi.doMock("./tracker-client", () => ({ createTrackerClient }));
    ({ runBranchRecordsForMergedPr } = await import("./merge-audit-finish"));
    ({ getOctokitForApp: getOctokit } = await import("@/lib/github"));
    vi.mocked(getOctokit).mockClear();
  });

  afterEach(() => {
    vi.doUnmock("./tracker-client");
  });

  function trackerWith(comments: Record<string, string[]>) {
    const getIssue = vi.fn(async (key: string) => ({
      key,
      comments: (comments[key] ?? []).map((text, index) => ({
        id: `c${index}`,
        text,
      })),
    }));
    const addComment = vi.fn(async () => {});
    createTrackerClient.mockReturnValue({
      getIssue,
      addComment,
    });
    return { getIssue, addComment };
  }

  const run = () =>
    runBranchRecordsForMergedPr({
      repoFullName: "acme-inc/acme-core",
      installationId: 99,
      prNumber: 7,
      prUrl: PR_URL,
      baseBranch: "staging",
      mergeSha: "0123456789abcdef0123456789abcdef01234567",
      referencedKeys: ["ACME-1"],
      config,
      logger: { warn: vi.fn() },
    });

  it("never mints an octokit when no key is carried", async () => {
    trackerWith({ "ACME-1": ["nothing here"] });
    const result = await run();
    expect(result.outcome).toBe("none_carried");
    expect(getOctokit).not.toHaveBeenCalled();
    expect(createTrackerClient).toHaveBeenCalledWith(config, {
      timeoutMs: 4_000,
    });
  });

  it("mints the octokit on the first PR comment write, with the installation id", async () => {
    const { addComment } = trackerWith({
      "ACME-1": ["PR merged: https://github.com/acme-inc/acme-core/pull/3"],
    });
    const octokit = fakeOctokit([
      {
        id: 5,
        login: resolveBotLogin(),
        body: renderNoticeComment(
          7,
          renderNoTicketNotice({ referencedKeys: ["ACME-1"], projects: [] }),
        ),
      },
    ]);
    vi.mocked(getOctokit).mockResolvedValue(
      octokit as unknown as Awaited<ReturnType<typeof getOctokitForApp>>,
    );
    const result = await run();
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(getOctokit).toHaveBeenCalledTimes(1);
    expect(getOctokit).toHaveBeenCalledWith({
      owner: "acme-inc",
      repo: "acme-core",
      installationId: 99,
    });
    expect(result.outcome).toBe("processed");
  });
});
