import {
  and,
  eq,
  getTableColumns,
  desc,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import * as schema from "../db/schema";
import type { DB } from "../db";
import type {
  SlackInstallation,
  SlackInstallationInsert,
  SlackAccount,
  SlackAccountInsert,
  SlackSettingsInsert,
  SlackAccountWithMetadata,
  SlackSettings,
} from "../db/types";
import { publishBroadcastUserMessage } from "../broadcast-server";
import { withBoundedTx } from "./self-heal-tx";

export class SlackWorkspaceBoundElsewhereError extends Error {
  constructor(public readonly teamId: string) {
    super(
      `Slack workspace ${teamId} is already installed for another organization`,
    );
    this.name = "SlackWorkspaceBoundElsewhereError";
  }
}

export async function getSlackAccounts({
  db,
  userId,
}: {
  db: DB;
  userId: string;
}): Promise<SlackAccountWithMetadata[]> {
  const result = await db
    .select({
      ...getTableColumns(schema.slackAccount),
      installation: schema.slackInstallation,
      settings: schema.slackSettings,
    })
    .from(schema.slackAccount)
    .leftJoin(
      schema.slackInstallation,
      eq(schema.slackAccount.teamId, schema.slackInstallation.teamId),
    )
    .leftJoin(
      schema.slackSettings,
      and(
        eq(schema.slackAccount.userId, schema.slackSettings.userId),
        eq(schema.slackAccount.teamId, schema.slackSettings.teamId),
      ),
    )
    .where(eq(schema.slackAccount.userId, userId));
  return result;
}

export async function getSlackAccountForSlackUserId({
  db,
  teamId,
  slackUserId,
}: {
  db: DB;
  teamId: string;
  slackUserId: string;
}): Promise<SlackAccount | null> {
  const result = await db.query.slackAccount.findFirst({
    where: and(
      eq(schema.slackAccount.slackUserId, slackUserId),
      eq(schema.slackAccount.teamId, teamId),
    ),
  });
  return result || null;
}

export async function getSlackAccountForTeam({
  db,
  userId,
  teamId,
}: {
  db: DB;
  userId: string;
  teamId: string;
}): Promise<SlackAccount | null> {
  const result = await db.query.slackAccount.findFirst({
    where: and(
      eq(schema.slackAccount.userId, userId),
      eq(schema.slackAccount.teamId, teamId),
    ),
  });
  return result || null;
}

export async function getSlackSettingsForTeam({
  db,
  userId,
  teamId,
}: {
  db: DB;
  userId: string;
  teamId: string;
}): Promise<SlackSettings | null> {
  const result = await db.query.slackSettings.findFirst({
    where: and(
      eq(schema.slackSettings.userId, userId),
      eq(schema.slackSettings.teamId, teamId),
    ),
  });
  return result || null;
}

export async function upsertSlackAccount({
  db,
  userId,
  teamId,
  account,
}: {
  db: DB;
  userId: string;
  teamId: string;
  account: Omit<SlackAccountInsert, "userId" | "teamId">;
}) {
  await db
    .insert(schema.slackAccount)
    .values({
      ...account,
      userId,
      teamId,
    })
    .onConflictDoUpdate({
      target: [schema.slackAccount.userId, schema.slackAccount.teamId],
      set: {
        ...account,
        updatedAt: new Date(),
      },
    });
  await publishBroadcastUserMessage({
    type: "user",
    id: userId,
    data: { slack: true },
  });
}

export async function deleteSlackAccount({
  db,
  userId,
  teamId,
}: {
  db: DB;
  userId: string;
  teamId: string;
}) {
  // The member's settings for the workspace go with the link: nothing else
  // would ever delete them (an uninstall only reaches members still linked).
  await db.transaction(async (tx) => {
    await tx
      .delete(schema.slackAccount)
      .where(
        and(
          eq(schema.slackAccount.userId, userId),
          eq(schema.slackAccount.teamId, teamId),
        ),
      );
    await tx
      .delete(schema.slackSettings)
      .where(
        and(
          eq(schema.slackSettings.userId, userId),
          eq(schema.slackSettings.teamId, teamId),
        ),
      );
  });
}

export async function getSlackInstallationForTeam({
  db,
  teamId,
}: {
  db: DB;
  teamId: string;
}): Promise<SlackInstallation | null> {
  const installation = await db.query.slackInstallation.findFirst({
    where: eq(schema.slackInstallation.teamId, teamId),
  });
  return installation || null;
}

export async function upsertSlackInstallation({
  db,
  userId,
  teamId,
  installation,
}: {
  db: DB;
  userId: string;
  teamId: string;
  installation: Omit<SlackInstallationInsert, "teamId">;
}) {
  // Make sure the user is part of this team
  const account = await getSlackAccountForTeam({ db, userId, teamId });
  if (!account) {
    throw new Error("User is not part of this team");
  }
  // A workspace belongs to one org (teamId is unique). Reinstalling may bind
  // an unbound workspace or refresh the same org's install, but never move a
  // workspace another org already holds.
  const rows = await db
    .insert(schema.slackInstallation)
    .values({
      ...installation,
      teamId,
    })
    .onConflictDoUpdate({
      target: [schema.slackInstallation.teamId],
      set: {
        ...installation,
        updatedAt: new Date(),
      },
      setWhere: or(
        isNull(schema.slackInstallation.organizationId),
        eq(
          schema.slackInstallation.organizationId,
          sql.raw(`excluded."organization_id"`),
        ),
      ),
    })
    .returning({ id: schema.slackInstallation.id });
  if (rows.length === 0) {
    throw new SlackWorkspaceBoundElsewhereError(teamId);
  }
  await publishBroadcastUserMessage({
    type: "user",
    id: userId,
    data: { slack: true },
  });
}

export async function upsertSlackSettings({
  db,
  userId,
  teamId,
  settings,
}: {
  db: DB;
  userId: string;
  teamId: string;
  settings: Omit<SlackSettingsInsert, "userId" | "teamId">;
}) {
  await db
    .insert(schema.slackSettings)
    .values({
      ...settings,
      userId,
      teamId,
    })
    .onConflictDoUpdate({
      target: [schema.slackSettings.userId, schema.slackSettings.teamId],
      set: {
        ...settings,
        updatedAt: new Date(),
      },
    });
  await publishBroadcastUserMessage({
    type: "user",
    id: userId,
    data: { slack: true },
  });
}

export async function getSlackAccountAndInstallationForWorkspace({
  db,
  userId,
  workspaceDomain,
}: {
  db: DB;
  userId: string;
  workspaceDomain: string;
}): Promise<{
  slackAccount: SlackAccount | null;
  slackInstallation: SlackInstallation | null;
}> {
  const slackAccount = await db.query.slackAccount.findFirst({
    where: and(
      eq(schema.slackAccount.userId, userId),
      eq(schema.slackAccount.slackTeamDomain, workspaceDomain),
    ),
  });
  if (!slackAccount) {
    return { slackAccount: null, slackInstallation: null };
  }
  const slackInstallation = await getSlackInstallationForTeam({
    db,
    teamId: slackAccount.teamId,
  });
  return { slackAccount, slackInstallation: slackInstallation || null };
}

export async function getSlackInstallationsForAdmin({
  db,
}: {
  db: DB;
}): Promise<SlackInstallation[]> {
  return await db.query.slackInstallation.findMany({
    orderBy: desc(schema.slackInstallation.createdAt),
  });
}

/**
 * A purge runs before Slack is acknowledged (ADR-016). Each statement is
 * capped, so one stuck statement cannot hold the acknowledgement open; the
 * transaction as a whole is a handful of such statements, not one bound.
 */
export const SLACK_PURGE_STATEMENT_TIMEOUT_MS = 2_000;

const SLACK_DELETE_CHUNK = 1_000;

function distinct(values: string[]): string[] {
  return [...new Set(values)];
}

function chunk<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < values.length; start += size) {
    chunks.push(values.slice(start, start + size));
  }
  return chunks;
}

export interface SlackWorkspacePurgeResult {
  accounts: number;
  settings: number;
  /** The members whose links were deleted, for a UI refresh by the caller. */
  userIds: string[];
}

export interface SlackAccountsDeleteResult {
  accounts: number;
  userIds: string[];
}

/**
 * Delete what is held for a Slack workspace: its members' linked accounts
 * (user tokens), their settings for it, and its installation (bot token), in
 * one transaction. Safe to repeat. ADR-015: with
 * `deleteSlackAccountsBySlackUserIds` the only code that deletes Slack rows
 * because Slack said so.
 *
 * `writtenBefore` keeps rows written after that moment: a late event must not
 * undo a link or an installation made after it happened. Without it,
 * everything for the workspace goes.
 */
export async function purgeSlackWorkspace({
  db,
  teamId,
  writtenBefore,
}: {
  db: DB;
  teamId: string;
  writtenBefore?: Date;
}): Promise<SlackWorkspacePurgeResult> {
  const { accounts, settings } = await withBoundedTx(
    db,
    async (tx) => {
      const accountRows = await tx
        .delete(schema.slackAccount)
        .where(
          and(
            eq(schema.slackAccount.teamId, teamId),
            writtenBefore
              ? lte(schema.slackAccount.updatedAt, writtenBefore)
              : undefined,
          ),
        )
        .returning({ userId: schema.slackAccount.userId });
      // With a cutoff, a member whose newer link was kept keeps their
      // settings too; settings with no link left in the workspace always go.
      const settingsRows = await tx
        .delete(schema.slackSettings)
        .where(
          and(
            eq(schema.slackSettings.teamId, teamId),
            writtenBefore
              ? sql`not exists (select 1 from ${schema.slackAccount} where ${schema.slackAccount.teamId} = ${teamId} and ${schema.slackAccount.userId} = ${schema.slackSettings.userId})`
              : undefined,
          ),
        )
        .returning({ userId: schema.slackSettings.userId });
      await tx
        .delete(schema.slackInstallation)
        .where(
          and(
            eq(schema.slackInstallation.teamId, teamId),
            writtenBefore
              ? lte(schema.slackInstallation.updatedAt, writtenBefore)
              : undefined,
          ),
        );
      return { accounts: accountRows, settings: settingsRows };
    },
    { statementTimeoutMs: SLACK_PURGE_STATEMENT_TIMEOUT_MS },
  );
  return {
    accounts: accounts.length,
    settings: settings.length,
    userIds: distinct(accounts.map((row) => row.userId)),
  };
}

/**
 * Delete the linked accounts of the named Slack users in one workspace, and
 * those members' settings for it. The installation stays: this is what a
 * revoked user token means (ADR-015).
 */
export async function deleteSlackAccountsBySlackUserIds({
  db,
  teamId,
  slackUserIds,
  linkedBefore,
}: {
  db: DB;
  teamId: string;
  slackUserIds: string[];
  /** Only links last written at or before this moment (a late event must not undo a newer link). */
  linkedBefore?: Date;
}): Promise<SlackAccountsDeleteResult> {
  if (slackUserIds.length === 0) {
    return { accounts: 0, userIds: [] };
  }
  const accounts = await withBoundedTx(
    db,
    async (tx) => {
      const accountRows: { userId: string }[] = [];
      // In chunks: one statement cannot bind more than 65,535 parameters, and
      // the list comes from the request.
      for (const ids of chunk(distinct(slackUserIds), SLACK_DELETE_CHUNK)) {
        const deleted = await tx
          .delete(schema.slackAccount)
          .where(
            and(
              eq(schema.slackAccount.teamId, teamId),
              inArray(schema.slackAccount.slackUserId, ids),
              linkedBefore
                ? lte(schema.slackAccount.updatedAt, linkedBefore)
                : undefined,
            ),
          )
          .returning({ userId: schema.slackAccount.userId });
        if (deleted.length > 0) {
          await tx.delete(schema.slackSettings).where(
            and(
              eq(schema.slackSettings.teamId, teamId),
              inArray(
                schema.slackSettings.userId,
                deleted.map((row) => row.userId),
              ),
            ),
          );
          accountRows.push(...deleted);
        }
      }
      return accountRows;
    },
    { statementTimeoutMs: SLACK_PURGE_STATEMENT_TIMEOUT_MS },
  );
  return {
    accounts: accounts.length,
    userIds: distinct(accounts.map((row) => row.userId)),
  };
}
