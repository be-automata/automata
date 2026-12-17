import crypto from "crypto";
import { inspect } from "node:util";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { publishBroadcastUserMessage } from "@terragon/shared/broadcast-server";
import {
  deleteSlackAccountsBySlackUserIds,
  getSlackInstallationForTeam,
  purgeSlackWorkspace,
} from "@terragon/shared/model/slack";

import { logBlockActionAttribution } from "./block-action-attribution";
import { handleSlackRequest } from "./handle-request";
import { handleAppMentionEvent } from "./handlers";
import { PLATFORM_SLACK_ROUTE } from "./route-fence";

vi.mock("./handlers", () => ({
  handleAppMentionEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./block-action-attribution", () => ({
  logBlockActionAttribution: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db", () => ({ db: {} }));

vi.mock("@terragon/shared/broadcast-server", () => ({
  publishBroadcastUserMessage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/wait-until", () => ({
  waitUntil: (promise: Promise<unknown>) => promise,
}));

// The lifecycle module (ADR-015) reaches the database only through these
// model functions, so they are the seam for "the purge is pending / failed".
vi.mock("@terragon/shared/model/slack", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@terragon/shared/model/slack")>()),
  getSlackInstallationForTeam: vi.fn(),
  purgeSlackWorkspace: vi.fn(),
  deleteSlackAccountsBySlackUserIds: vi.fn(),
}));

const SECRET = "signing-secret";
const MARKER = "MARKER-do-not-log-this-message-text";

function slackRequest(body: string): NextRequest {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return new NextRequest("https://example.com/api/webhooks/slack", {
    method: "POST",
    body,
    headers: {
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": `v0=${crypto
        .createHmac("sha256", SECRET)
        .update(`v0:${timestamp}:${body}`)
        .digest("hex")}`,
    },
  });
}

const UNINSTALL = JSON.stringify({
  type: "event_callback",
  team_id: "T1",
  api_app_id: "A1",
  event: { type: "app_uninstalled" },
});

const INSTALLATION = {
  id: "inst-1",
  teamId: "T1",
  organizationId: null,
  botUserId: "B1",
  appId: "A1",
  updatedAt: new Date(0),
};

function send(body: string): Promise<Response> {
  return handleSlackRequest({
    req: slackRequest(body),
    signingSecret: SECRET,
    route: PLATFORM_SLACK_ROUTE,
  });
}

/** Everything written to the console during the test, as one string. */
function logged(spies: ReturnType<typeof vi.spyOn>[]): string {
  return (
    spies
      .flatMap((spy) => spy.mock.calls)
      // `inspect`, not JSON: an Error serialises to "{}" and would hide what
      // a logged error object carries.
      .map((args) => inspect(args, { depth: 8, breakLength: Infinity }))
      .join("\n")
  );
}

describe("handleSlackRequest: lifecycle events (ADR-015, ADR-016)", () => {
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
    vi.mocked(handleAppMentionEvent).mockResolvedValue(undefined);
    vi.mocked(logBlockActionAttribution).mockResolvedValue(undefined);
    vi.mocked(getSlackInstallationForTeam).mockResolvedValue(
      INSTALLATION as never,
    );
    vi.mocked(purgeSlackWorkspace).mockResolvedValue({
      accounts: 1,
      settings: 1,
      userIds: ["user-1"],
    } as never);
  });

  afterEach(() => {
    // Only the console spies: restoring every mock would also strip the
    // module mocks' implementations for the next test.
    for (const spy of consoleSpies) {
      spy.mockRestore();
    }
  });

  it("R3.1: acknowledges an uninstall only after the purge resolved", async () => {
    let finishPurge: () => void = () => {};
    vi.mocked(purgeSlackWorkspace).mockReturnValue(
      new Promise((resolve) => {
        finishPurge = () =>
          resolve({ accounts: 1, settings: 1, userIds: [] } as never);
      }),
    );

    let acknowledged = false;
    const pending = (async () => {
      const response = await send(UNINSTALL);
      acknowledged = true;
      return response;
    })();
    await vi.waitFor(() =>
      expect(purgeSlackWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: "T1" }),
      ),
    );
    // Let anything already resolved run: the response must still be pending.
    await new Promise((resolve) => setImmediate(resolve));
    expect(acknowledged).toBe(false);

    finishPurge();
    const response = await pending;
    expect(response.status).toBe(200);
    expect(handleAppMentionEvent).not.toHaveBeenCalled();
  });

  it("R3.2: a purge that fails answers 5xx so Slack redelivers, and the redelivery succeeds", async () => {
    vi.mocked(purgeSlackWorkspace).mockRejectedValueOnce(
      new Error("connection terminated"),
    );
    const failed = await send(UNINSTALL);
    expect(failed.status).toBeGreaterThanOrEqual(500);

    const redelivered = await send(UNINSTALL);
    expect(redelivered.status).toBe(200);
    expect(purgeSlackWorkspace).toHaveBeenCalledTimes(2);
  });

  it("R1.5: an uninstall for a workspace we do not hold is acknowledged", async () => {
    vi.mocked(getSlackInstallationForTeam).mockResolvedValue(null);
    vi.mocked(purgeSlackWorkspace).mockResolvedValue({
      accounts: 0,
      settings: 0,
      userIds: [],
    } as never);
    const response = await send(UNINSTALL);
    expect(response.status).toBe(200);
    // Proves the lifecycle branch ran rather than the event falling through.
    expect(getSlackInstallationForTeam).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: "T1" }),
    );
  });

  it("a mention does not take the lifecycle path (regression guard)", async () => {
    const response = await send(
      JSON.stringify({
        type: "event_callback",
        team_id: "T1",
        event: { type: "app_mention", user: "U1", team: "T1", text: "hi" },
      }),
    );
    expect(response.status).toBe(200);
    expect(purgeSlackWorkspace).not.toHaveBeenCalled();
    expect(handleAppMentionEvent).toHaveBeenCalledTimes(1);
  });

  it("R6.1: a retried task's message text never reaches the log", async () => {
    const value = {
      user: "U1",
      text: MARKER,
      ts: "1.2",
      channel: "C1",
      thread_ts: "1.1",
      team: "T1",
    };
    const body = `payload=${encodeURIComponent(
      JSON.stringify({
        type: "block_actions",
        user: { id: "U1" },
        team: { id: "T1" },
        actions: [
          { action_id: "retry_task_creation", value: JSON.stringify(value) },
        ],
      }),
    )}`;
    const response = await send(body);
    expect(response.status).toBe(200);
    expect(handleAppMentionEvent).toHaveBeenCalledTimes(1);
    expect(logged(consoleSpies)).not.toContain(MARKER);
  });

  it("R6.1: a token revocation logs ids and counts, nothing else from the payload", async () => {
    vi.mocked(deleteSlackAccountsBySlackUserIds).mockResolvedValue({
      accounts: 1,
      userIds: ["user-1"],
    });
    const response = await send(
      JSON.stringify({
        type: "event_callback",
        team_id: "T1",
        api_app_id: "A1",
        token: MARKER,
        authorizations: [{ user_id: "U9", email: `${MARKER}@example.com` }],
        event: { type: "tokens_revoked", tokens: { oauth: ["U1"], bot: [] } },
      }),
    );
    expect(response.status).toBe(200);
    expect(deleteSlackAccountsBySlackUserIds).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: "T1", slackUserIds: ["U1"] }),
    );
    expect(logged(consoleSpies)).not.toContain(MARKER);
  });

  it("R6.1/R3.2: a failed purge logs the database's reason, not the query or the error object", async () => {
    const failure = Object.assign(
      new Error(`Failed query: delete from slack_account params: ${MARKER}`),
      {
        cause: Object.assign(
          new Error("canceling statement due to statement timeout"),
          { code: "57014" },
        ),
        request: { headers: { authorization: `Bearer ${MARKER}` } },
      },
    );
    vi.mocked(purgeSlackWorkspace).mockRejectedValueOnce(failure);
    const response = await send(UNINSTALL);
    expect(response.status).toBeGreaterThanOrEqual(500);
    const output = logged(consoleSpies);
    expect(output).toContain("statement timeout");
    expect(output).toContain("57014");
    expect(output).not.toContain(MARKER);
  });

  it("refreshes the affected members' pages after a purge", async () => {
    const response = await send(UNINSTALL);
    expect(response.status).toBe(200);
    await vi.waitFor(() =>
      expect(publishBroadcastUserMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: "user-1", data: { slack: true } }),
      ),
    );
  });

  it("R6.1: a failed purge logs the failure without the payload", async () => {
    vi.mocked(purgeSlackWorkspace).mockRejectedValueOnce(
      new Error("connection terminated"),
    );
    const response = await send(
      JSON.stringify({
        type: "event_callback",
        team_id: "T1",
        api_app_id: "A1",
        token: MARKER,
        event: { type: "app_uninstalled" },
      }),
    );
    expect(response.status).toBeGreaterThanOrEqual(500);
    const output = logged(consoleSpies);
    expect(output).toContain("connection terminated");
    expect(output).not.toContain(MARKER);
  });
});
