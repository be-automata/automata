import { describe, expect, it, vi } from "vitest";

import { env } from "@terragon/env/pkg-shared";

import { createDb } from "../db";
import { withBoundedTx } from "./self-heal-tx";
import {
  deleteSlackAccountsBySlackUserIds,
  purgeSlackWorkspace,
  SLACK_PURGE_STATEMENT_TIMEOUT_MS,
} from "./slack";

// The real helper, observed: the purge runs before Slack is acknowledged
// (ADR-016), so each of its statements must be capped (spec R3.3).
vi.mock("./self-heal-tx", async (importOriginal) => {
  const original = await importOriginal<typeof import("./self-heal-tx")>();
  return { ...original, withBoundedTx: vi.fn(original.withBoundedTx) };
});

// Non-null: the shared test setup always provides the throwaway database URL.
const db = createDb(env.DATABASE_URL!);

describe("slack purge statement timeout", () => {
  it("is two seconds", () => {
    expect(SLACK_PURGE_STATEMENT_TIMEOUT_MS).toBe(2_000);
  });

  it("purgeSlackWorkspace runs in a transaction with that cap", async () => {
    vi.mocked(withBoundedTx).mockClear();
    await purgeSlackWorkspace({ db, teamId: "TTIMEOUT-NONE" });
    expect(withBoundedTx).toHaveBeenCalledTimes(1);
    expect(vi.mocked(withBoundedTx).mock.calls[0]?.[2]).toEqual({
      statementTimeoutMs: SLACK_PURGE_STATEMENT_TIMEOUT_MS,
    });
  });

  it("deleteSlackAccountsBySlackUserIds runs in a transaction with that cap", async () => {
    vi.mocked(withBoundedTx).mockClear();
    await deleteSlackAccountsBySlackUserIds({
      db,
      teamId: "TTIMEOUT-NONE",
      slackUserIds: ["UNOBODY"],
    });
    expect(withBoundedTx).toHaveBeenCalledTimes(1);
    expect(vi.mocked(withBoundedTx).mock.calls[0]?.[2]).toEqual({
      statementTimeoutMs: SLACK_PURGE_STATEMENT_TIMEOUT_MS,
    });
  });
});
