import type { DB } from "@terragon/shared/db";
import {
  deleteSlackAccountsBySlackUserIds,
  getSlackInstallationForTeam,
  purgeSlackWorkspace,
} from "@terragon/shared/model/slack";

import { publishBroadcastUserMessage } from "@terragon/shared/broadcast-server";

import { waitUntil } from "@/lib/wait-until";

import { isRecord } from "./log";
import {
  getSlackInstallationForRoute,
  type SlackRequestRoute,
} from "./route-fence";

/**
 * Slack telling us the app, or some of its tokens, are gone from a workspace.
 * What must happen then is ADR-015; when it happens is ADR-016.
 *
 * Payload shapes: https://docs.slack.dev/reference/events/app_uninstalled and
 * https://docs.slack.dev/reference/events/tokens_revoked. Slack does not order
 * the two events, so each is handled on its own.
 */
export type SlackLifecycleEvent =
  | {
      kind: "app_uninstalled";
      teamId: string;
      appId: string | null;
      /** When Slack says it happened (epoch seconds), when the payload says. */
      eventTime?: number;
    }
  | {
      kind: "tokens_revoked";
      teamId: string;
      appId: string | null;
      eventTime?: number;
      /** Slack user ids whose user tokens were revoked (not the tokens). */
      userSlackIds: string[];
      /** Bot user ids whose bot token was revoked (not the tokens). */
      botSlackIds: string[];
    };

export type SlackLifecycleOutcome =
  | {
      action: "ignored";
      reason:
        | "no_installation_for_route"
        | "app_mismatch"
        | "nothing_revoked"
        | "stale_event";
    }
  | { action: "workspace_purged"; accounts: number; settings: number }
  | { action: "accounts_removed"; accounts: number };

function stringsIn(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** The lifecycle event in a verified payload, or null for any other payload. */
export function parseSlackLifecycleEvent(
  payload: unknown,
): SlackLifecycleEvent | null {
  if (!isRecord(payload) || payload.type !== "event_callback") {
    return null;
  }
  const teamId = payload.team_id;
  if (typeof teamId !== "string" || teamId === "") {
    return null;
  }
  const appId =
    typeof payload.api_app_id === "string" ? payload.api_app_id : null;
  const eventTime =
    typeof payload.event_time === "number" &&
    Number.isFinite(payload.event_time)
      ? { eventTime: payload.event_time }
      : {};
  const event = isRecord(payload.event) ? payload.event : null;
  if (event?.type === "app_uninstalled") {
    return { kind: "app_uninstalled", teamId, appId, ...eventTime };
  }
  if (event?.type === "tokens_revoked") {
    const tokens = isRecord(event.tokens) ? event.tokens : {};
    return {
      kind: "tokens_revoked",
      teamId,
      appId,
      ...eventTime,
      userSlackIds: stringsIn(tokens.oauth),
      botSlackIds: stringsIn(tokens.bot),
    };
  }
  return null;
}

/**
 * Slack redelivers a failed event minutes later, and can deliver late. An
 * uninstall that predates a reinstall must not delete the new installation,
 * so an event clearly older than the row it would delete is dropped. The
 * margin covers clock difference between Slack and this server; it errs
 * toward deleting.
 */
const STALE_EVENT_MARGIN_MS = 5_000;

/** The moment the event happened, or null when the payload did not say. */
function happenedAt(event: SlackLifecycleEvent): Date | null {
  return event.eventTime === undefined
    ? null
    : new Date(event.eventTime * 1000);
}

function predates(event: SlackLifecycleEvent, rowUpdatedAt: Date): boolean {
  const at = happenedAt(event);
  return (
    at !== null && at.getTime() < rowUpdatedAt.getTime() - STALE_EVENT_MARGIN_MS
  );
}

/**
 * Rows written after this moment are newer than the event and are kept: a
 * member who linked again, or an admin who reinstalled, after it happened.
 */
function staleCutoff(event: SlackLifecycleEvent): Date | undefined {
  const at = happenedAt(event);
  return at === null
    ? undefined
    : new Date(at.getTime() + STALE_EVENT_MARGIN_MS);
}

/**
 * Tell each affected member's open pages that their Slack state changed.
 * After the response: the rows are already gone, and a slow relay must not
 * delay Slack's acknowledgement (ADR-016).
 */
function broadcastSlackChange(userIds: string[]): void {
  if (userIds.length === 0) {
    return;
  }
  waitUntil(
    (async () => {
      const results = await Promise.allSettled(
        userIds.map((id) =>
          publishBroadcastUserMessage({
            type: "user",
            id,
            data: { slack: true },
          }),
        ),
      );
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) {
        console.error(
          `[slack webhook] lifecycle: ${failed} of ${results.length} refresh broadcasts failed`,
        );
      }
    })(),
  );
}

async function purge(
  db: DB,
  event: SlackLifecycleEvent,
): Promise<SlackLifecycleOutcome> {
  const { accounts, settings, userIds } = await purgeSlackWorkspace({
    db,
    teamId: event.teamId,
    writtenBefore: staleCutoff(event),
  });
  broadcastSlackChange(userIds);
  return { action: "workspace_purged", accounts, settings };
}

async function removeAccounts(
  db: DB,
  event: Extract<SlackLifecycleEvent, { kind: "tokens_revoked" }>,
): Promise<SlackLifecycleOutcome> {
  if (event.userSlackIds.length === 0) {
    return { action: "ignored", reason: "nothing_revoked" };
  }
  const { accounts, userIds } = await deleteSlackAccountsBySlackUserIds({
    db,
    teamId: event.teamId,
    slackUserIds: event.userSlackIds,
    // A member who linked again after the revocation keeps the new link.
    linkedBefore: staleCutoff(event),
  });
  broadcastSlackChange(userIds);
  return { action: "accounts_removed", accounts };
}

/**
 * Apply a lifecycle event for the app that signed the request. Database
 * errors propagate: the caller answers 5xx so Slack redelivers (ADR-016).
 */
export async function applySlackLifecycleEvent({
  db,
  event,
  route,
}: {
  db: DB;
  event: SlackLifecycleEvent;
  route: SlackRequestRoute;
}): Promise<SlackLifecycleOutcome> {
  const { teamId } = event;
  const anyInstallation = await getSlackInstallationForTeam({ db, teamId });

  if (!anyInstallation) {
    // On an org's route `team_id` is the org admin's to forge (ADR-012), and
    // with no installation there is nothing that ties the workspace to them.
    if (route.kind === "organization") {
      return { action: "ignored", reason: "no_installation_for_route" };
    }
    // Platform route: members link their account before an admin installs,
    // so a workspace can hold user tokens and no installation.
    return event.kind === "app_uninstalled"
      ? await purge(db, event)
      : await removeAccounts(db, event);
  }

  const installation = await getSlackInstallationForRoute({
    db,
    teamId,
    route,
  });
  if (!installation) {
    return { action: "ignored", reason: "no_installation_for_route" };
  }
  if (event.appId !== null && event.appId !== installation.appId) {
    return { action: "ignored", reason: "app_mismatch" };
  }
  if (
    event.kind === "app_uninstalled" ||
    event.botSlackIds.includes(installation.botUserId)
  ) {
    // The installation is the thing being deleted, so it is the yardstick:
    // an uninstall older than a reinstall must not remove the new one.
    if (predates(event, installation.updatedAt)) {
      return { action: "ignored", reason: "stale_event" };
    }
    return await purge(db, event);
  }
  // A user-token revocation is judged per link (`linkedBefore`), not by the
  // installation: a reinstall does not make an older revocation void.
  return await removeAccounts(db, event);
}
