import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LEGAL_ENTITY } from "@/lib/legal-entity";
import { SLACK_BOT_SCOPES } from "@/lib/slack-app-manifest";

import SlackLandingPage from "./page";

const html = renderToStaticMarkup(<SlackLandingPage />);

describe("/slack landing page (spec R8.2)", () => {
  it("has an overview, how it works with a screenshot, and what happens after install", () => {
    expect(html).toContain("Automata for Slack</h1>");
    expect(html).toContain("How it works in Slack");
    expect(html).toContain('data-testid="slack-screenshot"');
    expect(html).toContain("What happens after you install");
  });

  it("installs through sign-in, then the app's install flow", () => {
    expect(html).toMatch(
      /href="\/settings\/integrations"[^>]*data-testid="slack-install"/,
    );
  });

  it("links the privacy policy, names support, and warns that AI output can be inaccurate", () => {
    expect(html).toContain('href="/privacy#slack"');
    expect(html).toContain(`href="mailto:${LEGAL_ENTITY.supportEmail}"`);
    expect(html).toContain('data-testid="slack-ai-notice"');
    expect(html).toContain("can be inaccurate");
  });

  it("lists every requested scope", () => {
    for (const scope of SLACK_BOT_SCOPES) {
      expect(html).toContain(`<span class="font-mono">${scope}</span>`);
    }
  });

  it("divides register rows with the soft line, not a card border", () => {
    expect(html).toContain("divide-line-soft");
    expect(html).not.toContain("divide-border");
  });

  it("tells a signed-out visitor the true install path, in a register inside the layout's main", () => {
    expect(html).not.toContain("bg-card");
    expect(html).not.toContain("<main");
    // "Settings → Integrations" alone already appears in the steps list, so
    // assert the whole install instruction.
    expect(html).toContain("choose Connect Slack Workspace, then install");
    expect(html).not.toContain("then approve the app in Slack");
  });

  it("names no other company", () => {
    expect(html).not.toMatch(/terragon/i);
  });
});
