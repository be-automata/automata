import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LEGAL_ENTITY } from "@/lib/legal-entity";

import PrivacyPolicy, { metadata } from "./page";

const html = renderToStaticMarkup(<PrivacyPolicy />);

describe("privacy page — Slack data (spec R7)", () => {
  it("has a Slack section with what is collected, use, retention and requests", () => {
    expect(html).toContain('id="slack"');
    for (const heading of [
      "III. Slack Data",
      "What we collect from Slack",
      "How we use Slack data",
      "How long we keep Slack data",
      "Access and deletion requests",
    ]) {
      expect(html).toContain(heading);
    }
    for (const item of [
      "workspace ID, name and domain",
      "Slack user ID",
      "bot token",
      "text of a message that mentions the app",
    ]) {
      expect(html).toContain(item);
    }
    expect(html).toContain("When a workspace removes the app");
  });

  it("says Slack data does not train models and names the model provider", () => {
    expect(html).toContain(
      "We do not use Slack data to train or fine-tune AI models",
    );
    expect(html).toContain("Anthropic (Claude)");
  });

  it("promises no erasure of task text and says what a task keeps (#779)", () => {
    expect(html).not.toContain("erased");
    expect(html).toContain(
      "keeps the message and thread text after the app is removed",
    );
    expect(html).toContain("forked or redid");
  });

  it("says what is sent to OpenAI, and for what", () => {
    expect(html).toContain(
      "sent to OpenAI to generate the task&#x27;s title, branch name, summaries and pull-request text",
    );
  });

  it("gives one response time that agrees with the /slack page", () => {
    expect(html).toContain(
      "We reply within 2 business days and complete the request within 14 business days",
    );
    expect(html).toContain('data-testid="privacy-slack-contact"');
  });

  it("lists the location data and the install data it stores", () => {
    expect(html).toContain("The workspace ID, name and domain");
    expect(html).toContain("the channel ID, the message and thread timestamps");
    expect(html).toContain("the Slack user ID of the member who installed");
  });

  it("says removing the app deletes its tokens, linked accounts and Slack settings", () => {
    expect(html).toContain(
      "deletes its tokens, linked accounts and Slack settings",
    );
  });

  it("names the listing's entity, site and support address, and no other", () => {
    expect(html).toContain(`${LEGAL_ENTITY.name} Privacy Policy`);
    expect(html).toContain(`href="mailto:${LEGAL_ENTITY.supportEmail}"`);
    expect(html).toContain(`href="${LEGAL_ENTITY.site}"`);
    expect(metadata.title).toBe(`Privacy Policy - ${LEGAL_ENTITY.name}`);
    expect(html).not.toMatch(/terragon/i);
  });
});
