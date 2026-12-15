import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  buildSlackAppManifest,
  SLACK_BOT_SCOPE_REASONS,
  SLACK_BOT_SCOPES,
} from "./slack-app-manifest";

const MANIFEST_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../deploy/slack-app-manifest.json",
);

describe("slack app manifest", () => {
  it("the checked-in platform manifest matches the code", () => {
    const checkedIn = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    const appUrl = new URL(checkedIn.oauth_config.redirect_urls[0]).origin;
    expect(checkedIn).toEqual(
      buildSlackAppManifest({ appUrl, requestPath: "/api/webhooks/slack" }),
    );
  });

  it("requests no scope the code does not call", () => {
    expect([...SLACK_BOT_SCOPES].sort()).toEqual(
      [
        "app_mentions:read",
        "channels:history",
        "channels:read",
        "chat:write",
        "groups:history",
        "groups:read",
        "mpim:history",
        "mpim:read",
        "users:read",
      ].sort(),
    );
  });

  it("ADR-017: records the API method and the reason for every scope, and for nothing else", () => {
    expect(Object.keys(SLACK_BOT_SCOPE_REASONS).sort()).toEqual(
      [...SLACK_BOT_SCOPES].sort(),
    );
    for (const scope of SLACK_BOT_SCOPES) {
      const entry = SLACK_BOT_SCOPE_REASONS[scope];
      expect(entry.method, scope).toMatch(/\S/);
      // A reason says what the product does with the result, so it is a
      // sentence, not a restatement of the scope name.
      expect(entry.reason.length, scope).toBeGreaterThan(20);
    }
  });

  it("points an organization's own app at its own route", () => {
    const manifest = buildSlackAppManifest({
      appUrl: "https://example.test",
      requestPath: "/api/webhooks/slack/org-1",
    });
    expect(manifest.settings.event_subscriptions.request_url).toBe(
      "https://example.test/api/webhooks/slack/org-1",
    );
    expect(manifest.settings.interactivity.request_url).toBe(
      "https://example.test/api/webhooks/slack/org-1",
    );
  });
});

const SLACK_DOCS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../docs/content/docs/integrations/slack-integration.mdx",
);

describe("slack user docs (spec R9.1, design AD-6)", () => {
  it("the permissions table lists exactly the scopes, with their recorded method and reason", () => {
    const docs = readFileSync(SLACK_DOCS_PATH, "utf8");
    const rows = docs
      .split("\n")
      .filter((line) => /^\|\s*`[a-z_:]+`\s*\|/.test(line))
      .map((line) => line.split("|").map((cell) => cell.trim()));
    const table = Object.fromEntries(
      rows.map(([, scope, method, reason]) => [
        (scope ?? "").replaceAll("`", ""),
        { method, reason },
      ]),
    );
    expect(table).toEqual(SLACK_BOT_SCOPE_REASONS);
  });

  it("uses the listed app name only", () => {
    const docs = readFileSync(SLACK_DOCS_PATH, "utf8");
    expect(docs).not.toMatch(/terragon/i);
  });

  it("promises no erasure of task text while no code erases it (#779)", () => {
    const docs = readFileSync(SLACK_DOCS_PATH, "utf8");
    expect(docs).not.toMatch(/erased/i);
  });
});
