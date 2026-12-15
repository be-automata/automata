/**
 * The parts of a Slack payload that may be written to the log: which kind of
 * request it was and where it happened. Never the message text, a user's name
 * or email, a token, or a button's stored value (spec R6, Slack Developer
 * Policy: message content is the workspace's data).
 */
export interface SlackPayloadSummary {
  type?: string;
  eventType?: string;
  teamId?: string;
  channel?: string;
  ts?: string;
  eventId?: string;
  actionId?: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string");
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

export function summarizeSlackPayload(payload: unknown): SlackPayloadSummary {
  const event = field(payload, "event");
  const actions = field(payload, "actions");
  const firstAction = Array.isArray(actions) ? actions[0] : undefined;
  return {
    type: firstString(field(payload, "type")),
    eventType: firstString(field(event, "type")),
    teamId: firstString(
      field(payload, "team_id"),
      field(field(payload, "team"), "id"),
      field(event, "team"),
    ),
    channel: firstString(
      field(event, "channel"),
      field(field(payload, "channel"), "id"),
    ),
    ts: firstString(field(event, "ts"), field(field(payload, "message"), "ts")),
    eventId: firstString(field(payload, "event_id")),
    actionId: firstString(field(firstAction, "action_id")),
  };
}

/** The same summary for a bare `app_mention` event (no wrapper). */
export function summarizeSlackMention(event: unknown): SlackPayloadSummary {
  return summarizeSlackPayload({ type: "app_mention", event });
}

export { describeError } from "@/lib/describe-error";
