/**
 * The Slack app's permissions and its manifest — one definition for the OAuth
 * install URL (server-actions/slack.ts) and the manifest checked into
 * deploy/slack-app-manifest.json (a test keeps the two equal).
 *
 * Scopes are the minimum the code calls. Every scope change makes each
 * installed workspace re-approve the app (and an Enterprise Grid org
 * re-approve it org-wide), so add one only with the call that needs it.
 *
 * Scope policy for the Marketplace listing: docs/adr/ADR-017 (proposed).
 * Changing a scope: docs/runbooks/slack-marketplace-submission.md.
 */
export const SLACK_BOT_SCOPES = [
  // app_mention events.
  "app_mentions:read",
  // chat.postMessage: replies and setup prompts.
  "chat:write",
  // users.info, bots.info: readable names in the task prompt.
  "users:read",
  // conversations.history / .replies: confirm a mention and read its thread.
  "channels:history",
  "groups:history",
  "mpim:history",
  // conversations.info: the channel name in the task prompt.
  "channels:read",
  "groups:read",
  "mpim:read",
] as const;

export type SlackBotScope = (typeof SLACK_BOT_SCOPES)[number];

/**
 * Why each scope is requested: the Slack method the code calls and what the
 * product does with the result. Slack's review asks for this per scope, and a
 * scope with no entry here does not compile (ADR-017). The user docs and the
 * Marketplace listing are written from this record.
 */
export const SLACK_BOT_SCOPE_REASONS = {
  "app_mentions:read": {
    method: "Events API: app_mention",
    reason:
      "Receives the message that mentions the app, which is how a member starts a coding task.",
  },
  "chat:write": {
    method: "chat.postMessage",
    reason:
      "Replies in the thread with a link to the task, and prompts a member to link their account or finish setup.",
  },
  "users:read": {
    method: "users.info, bots.info",
    reason:
      "Shows who wrote each message in the thread by name instead of by id in the task given to the agent.",
  },
  "channels:history": {
    method: "conversations.history, conversations.replies",
    reason:
      "Confirms the mention with Slack and reads the thread it was posted in, in public channels, so the agent has the conversation as context.",
  },
  "groups:history": {
    method: "conversations.history, conversations.replies",
    reason:
      "Confirms the mention with Slack and reads the thread it was posted in, in private channels the app was invited to.",
  },
  "mpim:history": {
    method: "conversations.history, conversations.replies",
    reason:
      "Confirms the mention with Slack and reads the thread it was posted in, in group direct messages the app was added to.",
  },
  "channels:read": {
    method: "conversations.info",
    reason:
      "Reads the public channel's name so the task says where the request came from.",
  },
  "groups:read": {
    method: "conversations.info",
    reason:
      "Reads the private channel's name so the task says where the request came from.",
  },
  "mpim:read": {
    method: "conversations.info",
    reason:
      "Reads the group direct message's name so the task says where the request came from.",
  },
} satisfies Record<SlackBotScope, { method: string; reason: string }>;

/** Events the app subscribes to. */
export const SLACK_BOT_EVENTS = [
  "app_mention",
  "app_uninstalled",
  "tokens_revoked",
] as const;

/** "Sign in with Slack" scopes for linking a member's Slack account. */
export const SLACK_OPENID_SCOPES = ["openid", "profile", "email"] as const;

/**
 * The manifest for an app served at `appUrl`. `requestPath` is
 * /api/webhooks/slack for the platform app, /api/webhooks/slack/<orgId> for
 * an organization's own app.
 */
export function buildSlackAppManifest({
  appUrl,
  requestPath,
  name = "Automata",
}: {
  appUrl: string;
  requestPath: string;
  name?: string;
}) {
  const requestUrl = `${appUrl}${requestPath}`;
  return {
    display_information: {
      name,
      description: "Start coding agent tasks from Slack and get their results.",
      background_color: "#1a1a1a",
    },
    features: {
      bot_user: { display_name: name, always_online: true },
    },
    oauth_config: {
      redirect_urls: [`${appUrl}/api/auth/slack/callback`],
      scopes: {
        bot: [...SLACK_BOT_SCOPES],
        user: [...SLACK_OPENID_SCOPES],
      },
    },
    settings: {
      event_subscriptions: {
        request_url: requestUrl,
        bot_events: [...SLACK_BOT_EVENTS],
      },
      interactivity: { is_enabled: true, request_url: requestUrl },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}
