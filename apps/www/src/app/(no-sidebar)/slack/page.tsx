import type { Metadata } from "next";
import Link from "next/link";
import React from "react";

import Footer from "@/components/landing/sections/Footer";
import { LEGAL_ENTITY, SLACK_APP_NAME } from "@/lib/legal-entity";
import { SLACK_BOT_SCOPE_REASONS } from "@/lib/slack-app-manifest";

/**
 * Where Add to Slack goes. A signed-out visitor is redirected to the home page
 * with no return path, so the text beside the link spells out the steps.
 */
const SLACK_INSTALL_PATH = "/settings/integrations";

export const metadata: Metadata = {
  title: `${SLACK_APP_NAME} for Slack - start coding agent tasks from a thread`,
  description: `Mention @${SLACK_APP_NAME} in a Slack thread to start a coding agent task with the thread as context, and get a link to its result.`,
  robots: { index: true, follow: true },
};

const STEPS = [
  `An owner or admin of your ${LEGAL_ENTITY.name} organization opens Settings → Integrations, connects their Slack workspace, and installs the app into the organization.`,
  `Each other member connects their Slack account once, and picks a default repository.`,
  `A member mentions @${SLACK_APP_NAME} in a channel or thread and says what to change.`,
  `${SLACK_APP_NAME} starts a coding agent in an isolated sandbox, with the thread as context, and replies in the thread with a link to the task.`,
  `The agent works on a branch of the repository; you review its result and pull request in ${LEGAL_ENTITY.name}.`,
] as const;

const SECTION_HEADING =
  "font-mono text-[0.9375rem] font-bold leading-snug mb-3";

export default function SlackLandingPage() {
  return (
    <div className="flex flex-col min-h-screen w-full bg-background text-foreground">
      <div className="flex-1 mx-auto w-full max-w-3xl px-4 py-12 space-y-10">
        <header className="space-y-4">
          <h1 className="font-mono text-xl font-bold leading-tight">
            {SLACK_APP_NAME} for Slack
          </h1>
          <p className="font-sans text-[0.9375rem] leading-relaxed max-w-[68ch]">
            Start coding agent tasks from the conversation where the work is
            discussed. Mention @{SLACK_APP_NAME} in a thread, and an agent picks
            up the request with the thread so far as context, works in an
            isolated sandbox on your GitHub repository, and replies with a link
            to the task.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={SLACK_INSTALL_PATH}
              data-testid="slack-install"
              className="font-mono text-[0.8125rem] font-medium rounded-md bg-foreground text-background px-4 py-2 hover:bg-foreground/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
            >
              Add to Slack
            </Link>
            <span className="font-sans text-[0.8125rem] text-muted-foreground">
              Sign in to {LEGAL_ENTITY.name}, open Settings → Integrations,
              choose Connect Slack Workspace, then install the app into your
              organization (owners and admins).
            </span>
          </div>
        </header>

        <section aria-labelledby="how-heading">
          <h2 id="how-heading" className={SECTION_HEADING}>
            How it works in Slack
          </h2>
          <figure data-testid="slack-screenshot" className="space-y-2">
            <div
              role="img"
              aria-label="A Slack thread in which a member mentions the app and the app replies with a link to the task it created"
            >
              <ul className="border border-border rounded-lg divide-y divide-line-soft font-sans text-[0.8125rem]">
                <li className="px-3 py-2">
                  <span className="font-semibold">Dana</span>{" "}
                  <span className="text-muted-foreground">#payments</span>
                  <br />
                  The refund webhook retries forever when the order is gone.
                </li>
                <li className="px-3 py-2">
                  <span className="font-semibold">Sam</span>
                  <br />@{SLACK_APP_NAME} stop retrying when the order no longer
                  exists, and add a test.
                </li>
                <li className="px-3 py-2">
                  <span className="font-semibold">{SLACK_APP_NAME}</span>{" "}
                  <span className="text-muted-foreground">app</span>
                  <br />✅ Task created in acme/payments: https://…/task/…
                </li>
              </ul>
            </div>
            <figcaption className="font-sans text-[0.8125rem] text-muted-foreground">
              An example thread. The reply text is the one the app posts.
            </figcaption>
          </figure>
        </section>

        <section aria-labelledby="after-install-heading">
          <h2 id="after-install-heading" className={SECTION_HEADING}>
            What happens after you install
          </h2>
          <ol className="list-decimal ml-6 space-y-2 font-sans text-[0.9375rem] max-w-[68ch]">
            {STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="permissions-heading">
          <h2 id="permissions-heading" className={SECTION_HEADING}>
            Permissions the app asks for
          </h2>
          <ul className="border border-border rounded-lg divide-y divide-line-soft font-sans text-[0.8125rem]">
            {Object.entries(SLACK_BOT_SCOPE_REASONS).map(([scope, entry]) => (
              <li key={scope} className="px-3 py-2">
                <span className="font-mono">{scope}</span>: {entry.reason}
              </li>
            ))}
          </ul>
        </section>

        <section
          aria-labelledby="ai-notice-heading"
          data-testid="slack-ai-notice"
        >
          <h2 id="ai-notice-heading" className={SECTION_HEADING}>
            About AI output
          </h2>
          <p className="font-sans text-[0.9375rem] max-w-[68ch]">
            {SLACK_APP_NAME} uses AI models to write code. Their output can be
            inaccurate or incomplete: review every change and pull request
            before you merge it.
          </p>
        </section>

        <section aria-labelledby="data-heading">
          <h2 id="data-heading" className={SECTION_HEADING}>
            Your data
          </h2>
          <p className="font-sans text-[0.9375rem] max-w-[68ch]">
            The app reads a thread only when it is mentioned in it. Removing the
            app from your workspace deletes its tokens, linked accounts and
            Slack settings. Read the{" "}
            <Link
              href="/privacy#slack"
              className="underline"
              data-testid="slack-privacy-link"
            >
              privacy policy
            </Link>{" "}
            for what is collected, how long it is kept, and how to ask for it to
            be deleted.
          </p>
        </section>

        <section aria-labelledby="support-heading">
          <h2 id="support-heading" className={SECTION_HEADING}>
            Support
          </h2>
          <p className="font-sans text-[0.9375rem]">
            Email{" "}
            <a
              href={`mailto:${LEGAL_ENTITY.supportEmail}`}
              className="underline"
              data-testid="slack-support"
            >
              {LEGAL_ENTITY.supportEmail}
            </a>
            . We answer within 2 business days.
          </p>
        </section>
      </div>
      <Footer />
    </div>
  );
}
