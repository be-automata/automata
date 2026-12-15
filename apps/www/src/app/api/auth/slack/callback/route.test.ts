import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { env } from "@terragon/env/apps-www";

import { encodeSlackOAuthState } from "@/lib/slack-oauth-state";

import { GET } from "./route";

const USER_ID = "user-1";
/** Thrown by the stand-in for the first step after the state checks. */
const PAST_STATE_CHECKS = "PAST_STATE_CHECKS";

vi.mock("@/lib/auth-server", () => ({
  getUserIdOrNull: vi.fn(async () => "user-1"),
}));

// `redirect` never returns in Next; here it throws the target so a test can
// read where the callback sent the user.
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

vi.mock("@/lib/db", () => ({ db: {} }));

vi.mock("@/server-lib/slack-config", () => ({
  resolveSlackAppConfig: vi.fn(async () => {
    throw new Error("PAST_STATE_CHECKS");
  }),
}));

function callback(ageMs: number): Promise<unknown> {
  const state = encodeSlackOAuthState(
    { userId: USER_ID, organizationId: null, type: "app_install" },
    env.ENCRYPTION_MASTER_KEY,
    Date.now() - ageMs,
  );
  const url = new URL("https://example.com/api/auth/slack/callback");
  url.searchParams.set("code", "code-1");
  url.searchParams.set("state", state);
  return GET(new NextRequest(url));
}

describe("Slack OAuth callback: state lifetime (spec R5.1, ADR-017)", () => {
  it("accepts a state minted a minute ago", async () => {
    await expect(callback(60 * 1000)).rejects.toThrow(PAST_STATE_CHECKS);
  });

  it("rejects a state minted eleven minutes ago as invalid_state", async () => {
    await expect(callback(11 * 60 * 1000)).rejects.toThrow(
      /REDIRECT .*status=error&code=invalid_state/,
    );
  });
});
