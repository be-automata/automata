import { describe, expect, it, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";

import * as schema from "@terragon/shared/db/schema";
import {
  createTestOrg,
  createTestUser,
} from "@terragon/shared/model/test-helpers";

import { db } from "@/lib/db";

import {
  applySlackLifecycleEvent,
  parseSlackLifecycleEvent,
} from "./lifecycle";
import { PLATFORM_SLACK_ROUTE } from "./route-fence";

// Payload shapes: https://docs.slack.dev/reference/events/app_uninstalled and
// https://docs.slack.dev/reference/events/tokens_revoked (read 2026-12-06).
// `tokens.oauth` / `tokens.bot` are arrays of user ids, not token strings.

describe("parseSlackLifecycleEvent", () => {
  it("reads app_uninstalled from the event_callback wrapper", () => {
    expect(
      parseSlackLifecycleEvent({
        type: "event_callback",
        team_id: "T1",
        api_app_id: "A1",
        event: { type: "app_uninstalled" },
      }),
    ).toEqual({ kind: "app_uninstalled", teamId: "T1", appId: "A1" });
  });

  it("reads the revoked user ids and bot ids from tokens_revoked", () => {
    expect(
      parseSlackLifecycleEvent({
        type: "event_callback",
        team_id: "T1",
        api_app_id: "A1",
        event: {
          type: "tokens_revoked",
          tokens: { oauth: ["U1", "U2"], bot: ["B1"] },
        },
      }),
    ).toEqual({
      kind: "tokens_revoked",
      teamId: "T1",
      appId: "A1",
      userSlackIds: ["U1", "U2"],
      botSlackIds: ["B1"],
    });
  });

  it("treats missing or malformed token lists as empty, without throwing", () => {
    expect(
      parseSlackLifecycleEvent({
        type: "event_callback",
        team_id: "T1",
        event: { type: "tokens_revoked", tokens: { oauth: "U1", bot: [7] } },
      }),
    ).toEqual({
      kind: "tokens_revoked",
      teamId: "T1",
      appId: null,
      userSlackIds: [],
      botSlackIds: [],
    });
  });

  it.each([
    [
      "a mention",
      { type: "event_callback", team_id: "T1", event: { type: "app_mention" } },
    ],
    ["a URL verification", { type: "url_verification", challenge: "c" }],
    [
      "an uninstall without a team",
      { type: "event_callback", event: { type: "app_uninstalled" } },
    ],
    ["a string", "app_uninstalled"],
    ["null", null],
  ])("is null for %s", (_name, payload) => {
    expect(parseSlackLifecycleEvent(payload)).toBeNull();
  });
});

describe("applySlackLifecycleEvent", () => {
  let teamId: string;
  let otherTeamId: string;
  let userId: string;
  let otherUserId: string;
  let slackUserId: string;
  let otherSlackUserId: string;

  async function seedWorkspace({
    team,
    user,
    slackUser,
    organizationId = null,
  }: {
    team: string;
    user: string;
    slackUser: string;
    organizationId?: string | null;
  }) {
    await db.insert(schema.slackAccount).values({
      userId: user,
      teamId: team,
      slackUserId: slackUser,
      slackTeamName: "Team",
      slackTeamDomain: "team",
      accessTokenEncrypted: "encrypted-user-token",
    });
    await db.insert(schema.slackSettings).values({
      userId: user,
      teamId: team,
      defaultRepoFullName: "org/repo",
    });
    await db.insert(schema.slackInstallation).values({
      teamId: team,
      organizationId,
      teamName: "Team",
      botUserId: `B-${team}`,
      botAccessTokenEncrypted: "encrypted-bot-token",
      scope: "chat:write",
      appId: "A1",
    });
  }

  async function rowCounts(team: string) {
    const [installations, accounts, settings] = await Promise.all([
      db.query.slackInstallation.findMany({
        where: eq(schema.slackInstallation.teamId, team),
      }),
      db.query.slackAccount.findMany({
        where: eq(schema.slackAccount.teamId, team),
      }),
      db.query.slackSettings.findMany({
        where: eq(schema.slackSettings.teamId, team),
      }),
    ]);
    return {
      installations: installations.length,
      accounts: accounts.length,
      settings: settings.length,
    };
  }

  const FULL = { installations: 1, accounts: 1, settings: 1 };
  const EMPTY = { installations: 0, accounts: 0, settings: 0 };

  beforeEach(async () => {
    teamId = `T${nanoid(10)}`;
    otherTeamId = `T${nanoid(10)}`;
    slackUserId = `U${nanoid(10)}`;
    otherSlackUserId = `U${nanoid(10)}`;
    const [first, second] = await Promise.all([
      createTestUser({ db }),
      createTestUser({ db }),
    ]);
    userId = first.user.id;
    otherUserId = second.user.id;
    await seedWorkspace({ team: teamId, user: userId, slackUser: slackUserId });
    await seedWorkspace({
      team: otherTeamId,
      user: otherUserId,
      slackUser: otherSlackUserId,
    });
  });

  it("R1.1/R1.2/R1.4: app_uninstalled deletes that workspace's rows and no other's", async () => {
    const outcome = await applySlackLifecycleEvent({
      db,
      event: { kind: "app_uninstalled", teamId, appId: "A1" },
      route: PLATFORM_SLACK_ROUTE,
    });
    expect(outcome).toEqual({
      action: "workspace_purged",
      accounts: 1,
      settings: 1,
    });
    expect(await rowCounts(teamId)).toEqual(EMPTY);
    expect(await rowCounts(otherTeamId)).toEqual(FULL);
  });

  it("R1.5: the same event twice, or for an unknown workspace, changes nothing and does not throw", async () => {
    const event = { kind: "app_uninstalled" as const, teamId, appId: "A1" };
    await applySlackLifecycleEvent({ db, event, route: PLATFORM_SLACK_ROUTE });
    await applySlackLifecycleEvent({ db, event, route: PLATFORM_SLACK_ROUTE });
    await applySlackLifecycleEvent({
      db,
      event: { kind: "app_uninstalled", teamId: "TUNKNOWN", appId: null },
      route: PLATFORM_SLACK_ROUTE,
    });
    expect(await rowCounts(teamId)).toEqual(EMPTY);
    expect(await rowCounts(otherTeamId)).toEqual(FULL);
  });

  it("R1.6: on an organization's route, an event naming another organization's workspace is ignored", async () => {
    const [ownerOrg, forgerOrg] = await Promise.all([
      createTestOrg({ db, name: "Owner" }),
      createTestOrg({ db, name: "Forger" }),
    ]);
    await db
      .update(schema.slackInstallation)
      .set({ organizationId: ownerOrg })
      .where(eq(schema.slackInstallation.teamId, teamId));

    const outcome = await applySlackLifecycleEvent({
      db,
      event: { kind: "app_uninstalled", teamId, appId: "A1" },
      route: { kind: "organization", organizationId: forgerOrg },
    });
    expect(outcome).toEqual({
      action: "ignored",
      reason: "no_installation_for_route",
    });
    expect(await rowCounts(teamId)).toEqual(FULL);
  });

  it("R1.6: on an organization's route, a workspace with no installation is never touched", async () => {
    await db
      .delete(schema.slackInstallation)
      .where(eq(schema.slackInstallation.teamId, teamId));
    const forgerOrg = await createTestOrg({ db, name: "Forger" });
    const outcome = await applySlackLifecycleEvent({
      db,
      event: { kind: "app_uninstalled", teamId, appId: null },
      route: { kind: "organization", organizationId: forgerOrg },
    });
    expect(outcome.action).toBe("ignored");
    expect(await rowCounts(teamId)).toEqual({ ...FULL, installations: 0 });
  });

  it("ignores an event from a different Slack app than the one installed", async () => {
    const outcome = await applySlackLifecycleEvent({
      db,
      event: { kind: "app_uninstalled", teamId, appId: "AOTHER" },
      route: PLATFORM_SLACK_ROUTE,
    });
    expect(outcome).toEqual({ action: "ignored", reason: "app_mismatch" });
    expect(await rowCounts(teamId)).toEqual(FULL);
  });

  it("R2.1: tokens_revoked naming the installation's bot user purges the workspace", async () => {
    const outcome = await applySlackLifecycleEvent({
      db,
      event: {
        kind: "tokens_revoked",
        teamId,
        appId: "A1",
        userSlackIds: [],
        botSlackIds: [`B-${teamId}`],
      },
      route: PLATFORM_SLACK_ROUTE,
    });
    expect(outcome.action).toBe("workspace_purged");
    expect(await rowCounts(teamId)).toEqual(EMPTY);
    expect(await rowCounts(otherTeamId)).toEqual(FULL);
  });

  it("R2.2: tokens_revoked for users removes exactly their accounts and settings, and keeps the installation", async () => {
    const third = await createTestUser({ db });
    const thirdSlackUserId = `U${nanoid(10)}`;
    await db.insert(schema.slackAccount).values({
      userId: third.user.id,
      teamId,
      slackUserId: thirdSlackUserId,
      slackTeamName: "Team",
      slackTeamDomain: "team",
      accessTokenEncrypted: "encrypted-user-token",
    });

    const outcome = await applySlackLifecycleEvent({
      db,
      event: {
        kind: "tokens_revoked",
        teamId,
        appId: "A1",
        userSlackIds: [slackUserId, otherSlackUserId],
        botSlackIds: [],
      },
      route: PLATFORM_SLACK_ROUTE,
    });
    expect(outcome).toEqual({ action: "accounts_removed", accounts: 1 });
    // The named user is gone; the third user of the workspace stays.
    const remaining = await db.query.slackAccount.findMany({
      where: eq(schema.slackAccount.teamId, teamId),
    });
    expect(remaining.map((row) => row.slackUserId)).toEqual([thirdSlackUserId]);
    expect(await rowCounts(teamId)).toEqual({
      installations: 1,
      accounts: 1,
      settings: 0,
    });
    // `otherSlackUserId` belongs to the other workspace: untouched.
    expect(await rowCounts(otherTeamId)).toEqual(FULL);
  });

  it("a tokens_revoked that names nobody we hold is ignored", async () => {
    const outcome = await applySlackLifecycleEvent({
      db,
      event: {
        kind: "tokens_revoked",
        teamId,
        appId: "A1",
        userSlackIds: [],
        botSlackIds: ["BSOMEONE-ELSE"],
      },
      route: PLATFORM_SLACK_ROUTE,
    });
    expect(outcome).toEqual({ action: "ignored", reason: "nothing_revoked" });
    expect(await rowCounts(teamId)).toEqual(FULL);
  });

  it("ADR-015 step 3: on the platform route, a workspace linked but never installed still loses its accounts", async () => {
    await db
      .delete(schema.slackInstallation)
      .where(eq(schema.slackInstallation.teamId, teamId));
    const outcome = await applySlackLifecycleEvent({
      db,
      event: {
        kind: "tokens_revoked",
        teamId,
        appId: null,
        userSlackIds: [slackUserId],
        botSlackIds: [],
      },
      route: PLATFORM_SLACK_ROUTE,
    });
    expect(outcome).toEqual({ action: "accounts_removed", accounts: 1 });
    expect(await rowCounts(teamId)).toEqual(EMPTY);
  });

  describe("late and redelivered events", () => {
    const secondsFromNow = (delta: number) =>
      Math.floor(Date.now() / 1000) + delta;

    async function backdateAccount(slackUser: string, hours: number) {
      await db
        .update(schema.slackAccount)
        .set({ updatedAt: new Date(Date.now() - hours * 3600 * 1000) })
        .where(eq(schema.slackAccount.slackUserId, slackUser));
    }

    it("an uninstall that predates the current installation (a reinstall) deletes nothing", async () => {
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "app_uninstalled",
          teamId,
          appId: "A1",
          eventTime: secondsFromNow(-3600),
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome).toEqual({ action: "ignored", reason: "stale_event" });
      expect(await rowCounts(teamId)).toEqual(FULL);
    });

    it("an uninstall after the installation was written still purges", async () => {
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "app_uninstalled",
          teamId,
          appId: "A1",
          eventTime: secondsFromNow(60),
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome.action).toBe("workspace_purged");
      expect(await rowCounts(teamId)).toEqual(EMPTY);
    });

    it("an uninstall stamped a moment before the row (clock difference) still purges", async () => {
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "app_uninstalled",
          teamId,
          appId: "A1",
          eventTime: secondsFromNow(-2),
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome.action).toBe("workspace_purged");
      expect(await rowCounts(teamId)).toEqual(EMPTY);
    });

    it("a late user revocation still removes the old link after the admin reinstalled", async () => {
      // Linked two hours ago, revoked an hour ago, installation written now.
      await backdateAccount(slackUserId, 2);
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "tokens_revoked",
          teamId,
          appId: "A1",
          eventTime: secondsFromNow(-3600),
          userSlackIds: [slackUserId],
          botSlackIds: [],
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome).toEqual({ action: "accounts_removed", accounts: 1 });
      expect(await rowCounts(teamId)).toEqual({
        installations: 1,
        accounts: 0,
        settings: 0,
      });
    });

    it("a user revocation that predates the member's current link keeps the link", async () => {
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "tokens_revoked",
          teamId,
          appId: "A1",
          eventTime: secondsFromNow(-3600),
          userSlackIds: [slackUserId],
          botSlackIds: [],
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome).toEqual({ action: "accounts_removed", accounts: 0 });
      expect(await rowCounts(teamId)).toEqual(FULL);
    });

    it("on the never-installed path, a late uninstall keeps a member who linked again", async () => {
      await db
        .delete(schema.slackInstallation)
        .where(eq(schema.slackInstallation.teamId, teamId));
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "app_uninstalled",
          teamId,
          appId: null,
          eventTime: secondsFromNow(-3600),
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome).toEqual({
        action: "workspace_purged",
        accounts: 0,
        settings: 0,
      });
      expect(await rowCounts(teamId)).toEqual({ ...FULL, installations: 0 });
    });

    it("on the never-installed path, a late uninstall still removes a link older than it", async () => {
      await db
        .delete(schema.slackInstallation)
        .where(eq(schema.slackInstallation.teamId, teamId));
      await backdateAccount(slackUserId, 2);
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "app_uninstalled",
          teamId,
          appId: null,
          eventTime: secondsFromNow(-3600),
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome).toEqual({
        action: "workspace_purged",
        accounts: 1,
        settings: 1,
      });
      expect(await rowCounts(teamId)).toEqual(EMPTY);
    });

    it("on the never-installed path, a stale user revocation keeps a newer link", async () => {
      await db
        .delete(schema.slackInstallation)
        .where(eq(schema.slackInstallation.teamId, teamId));
      const outcome = await applySlackLifecycleEvent({
        db,
        event: {
          kind: "tokens_revoked",
          teamId,
          appId: null,
          eventTime: secondsFromNow(-3600),
          userSlackIds: [slackUserId],
          botSlackIds: [],
        },
        route: PLATFORM_SLACK_ROUTE,
      });
      expect(outcome).toEqual({ action: "accounts_removed", accounts: 0 });
      expect((await rowCounts(teamId)).accounts).toBe(1);
    });

    it("reads event_time from the payload", () => {
      expect(
        parseSlackLifecycleEvent({
          type: "event_callback",
          team_id: "T1",
          api_app_id: "A1",
          event_time: 1234567890,
          event: { type: "app_uninstalled" },
        }),
      ).toEqual({
        kind: "app_uninstalled",
        teamId: "T1",
        appId: "A1",
        eventTime: 1234567890,
      });
    });
  });
});
