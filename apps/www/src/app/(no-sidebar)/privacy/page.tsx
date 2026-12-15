import type { Metadata } from "next";
import React from "react";

import Footer from "@/components/landing/sections/Footer";
import { LEGAL_ENTITY, SLACK_APP_NAME } from "@/lib/legal-entity";

export const metadata: Metadata = {
  title: `Privacy Policy - ${LEGAL_ENTITY.name}`,
  description: `Privacy Policy for ${LEGAL_ENTITY.name}. Learn how we collect, use, and protect your personal information, including data from Slack, when you use our AI coding agent platform.`,
  robots: {
    index: true,
    follow: true,
  },
};

export default function PrivacyPolicy() {
  return (
    <div className="flex flex-col min-h-screen w-full">
      <main className="flex-1 container mx-auto px-4 py-12 max-w-4xl">
        <article className="prose prose-slate max-w-none">
          <header className="text-center mb-12">
            <h1 className="text-4xl font-bold tracking-tight text-foreground mb-4">
              {LEGAL_ENTITY.name} Privacy Policy
            </h1>
            <div className="text-muted-foreground">
              <p>Effective Date: December 15, 2026</p>
            </div>
          </header>

          <div className="space-y-8 text-foreground leading-relaxed">
            <section>
              <p className="text-lg leading-relaxed">
                {LEGAL_ENTITY.name} (&quot;{LEGAL_ENTITY.name},&quot;
                &quot;we,&quot; &quot;us,&quot; or &quot;our&quot;) is committed
                to protecting your privacy. This Privacy Policy describes how we
                collect, use, share, and protect information when you access or
                use our website at {LEGAL_ENTITY.site}, its documentation, our
                Slack app, and related services (the &quot;Services&quot;).
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-foreground mb-4">
                I. Information We Collect
              </h2>

              <div className="space-y-6">
                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    1. Information Collected via Technology
                  </h3>
                  <p className="mb-3">
                    We automatically collect certain non-personal and session
                    data, including:
                  </p>
                  <ul className="list-disc ml-6 space-y-2">
                    <li>IP addresses (used for rate limiting)</li>
                    <li>Browser user agent strings</li>
                    <li>Session tokens and expiration times</li>
                    <li>Usage metrics and event tracking</li>
                    <li>
                      Device preferences (via cookies/local storage) such as
                      selected AI model, repository or branch, timezone, UI
                      state, and git checkpointing
                    </li>
                  </ul>
                  <p className="mt-4">
                    We use cookies and client-side storage to remember
                    device-specific preferences. These generally expire after
                    one year. We do not use browser fingerprinting or cross-site
                    tracking pixels.
                  </p>
                </div>

                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    2. Information You Provide by Registering
                  </h3>
                  <p className="mb-3">
                    When you sign up or log in via OAuth integrations, we
                    collect account and identity data from your connected
                    provider, which may include:
                  </p>
                  <ul className="list-disc ml-6 space-y-2">
                    <li>Name</li>
                    <li>
                      Email address (verified, for authentication and
                      communication)
                    </li>
                    <li>Profile image/avatar (if available)</li>
                    <li>GitHub account ID (for authentication)</li>
                    <li>Slack user ID (if you enable Slack integration)</li>
                    <li>Timestamps for account creation and updates</li>
                  </ul>
                  <p className="mt-4">
                    We also store encrypted credentials and tokens required for
                    service integrations and model access. All such data is
                    encrypted both in transit and at rest.
                  </p>
                  <p className="mt-4">
                    We do not collect credit card information, billing
                    addresses, or payment details.
                  </p>
                </div>

                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    3. Children's Privacy
                  </h3>
                  <p>
                    Our Services are not directed to children under 13. We do
                    not knowingly collect personal information from minors. A
                    valid GitHub account is required for use.
                  </p>
                </div>
              </div>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-foreground mb-4">
                II. How We Use & Share Information
              </h2>

              <div className="space-y-6">
                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    Personal Information
                  </h3>
                  <p className="mb-3">
                    We do not rent, sell, or trade your personal information for
                    marketing. We use it to:
                  </p>
                  <ul className="list-disc ml-6 space-y-2">
                    <li>Operate, maintain, and improve our Services</li>
                    <li>Authenticate users and enable integrations</li>
                    <li>Communicate about accounts, features, and support</li>
                    <li>Enforce terms, prevent fraud, and ensure security</li>
                    <li>Send marketing communications where permitted</li>
                  </ul>
                  <p className="mt-4 mb-3">
                    We share personal information only as necessary with:
                  </p>
                  <ul className="list-disc ml-6 space-y-2">
                    <li>
                      Service providers under contract (hosting, email,
                      analytics, logging, cloud infrastructure)
                    </li>
                    <li>
                      Integration/OAuth providers (GitHub, Slack, OpenAI,
                      Claude, Gemini, Amp)
                    </li>
                    <li>Legal or regulatory authorities when required</li>
                  </ul>
                </div>

                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    Non-Personal Information
                  </h3>
                  <p>
                    We may use or disclose non-personal information for any
                    purpose, including trend analysis, service improvement, and
                    aggregate reporting.
                  </p>
                  <p className="mt-4">
                    We may use aggregated and anonymized User Content to improve
                    the Services for you.
                  </p>
                </div>
              </div>
            </section>

            <section id="slack" aria-labelledby="slack-data-heading">
              <h2
                id="slack-data-heading"
                className="text-2xl font-semibold text-foreground mb-4"
              >
                III. Slack Data
              </h2>
              <p className="mb-6">
                This section applies when a workspace installs the{" "}
                {SLACK_APP_NAME} Slack app, or a member links their Slack
                account to {LEGAL_ENTITY.name}.
              </p>

              <div className="space-y-6">
                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    What we collect from Slack
                  </h3>
                  <ul className="list-disc ml-6 space-y-2">
                    <li>The workspace ID, name and domain</li>
                    <li>
                      The Slack user ID of each member who links their account,
                      and the name and email Slack shares when they sign in with
                      Slack
                    </li>
                    <li>
                      The bot token Slack issues to the app on install, and the
                      token of each member who links their account, stored
                      encrypted
                    </li>
                    <li>
                      The text of a message that mentions the app, the text of
                      the thread it was posted in so far (up to 100 messages),
                      the names of the people who wrote or are mentioned in that
                      thread, and the channel name
                    </li>
                    <li>
                      Where the mention happened: the channel ID, the message
                      and thread timestamps, and a link to the message
                    </li>
                    <li>
                      On install: the Slack user ID of the member who installed
                      the app, the app&apos;s bot user ID, and the Enterprise
                      Grid ID and name where Slack provides them
                    </li>
                  </ul>
                  <p className="mt-4">
                    The app reads a thread only when it is mentioned in it. It
                    does not read other messages, channels or files.
                  </p>
                </div>

                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    How we use Slack data
                  </h3>
                  <p className="mb-3">
                    We use Slack data only to run the coding task a member asks
                    for by mentioning the app: to create the task with the
                    thread as context, to reply in the thread with a link to the
                    task, and to ask a member to finish setup.
                  </p>
                  <p className="mb-3">
                    To run the task, the message and thread text are sent to the
                    provider of the AI model selected for the task (Anthropic
                    (Claude) by default). The message and thread text are also
                    sent to OpenAI to generate the task&apos;s title, branch
                    name, summaries and pull-request text.
                  </p>
                  <p>
                    We do not use Slack data to train or fine-tune AI models, we
                    do not sell it, and we do not share it with anyone except
                    those providers and the service providers listed above.
                  </p>
                </div>

                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    How long we keep Slack data
                  </h3>
                  <ul className="list-disc ml-6 space-y-2">
                    <li>
                      Workspace tokens, linked accounts and Slack settings are
                      kept while the app is installed.
                    </li>
                    <li>
                      When a workspace removes the app, or Slack revokes its
                      tokens, we delete that workspace&apos;s tokens, linked
                      accounts and Slack settings as soon as Slack tells us.
                    </li>
                    <li>
                      A task created from a Slack mention keeps the message and
                      thread text after the app is removed, with the names, the
                      channel name and the link to the message. The member who
                      started it can delete the task, which removes it and its
                      messages from {LEGAL_ENTITY.name}; a task they forked or
                      redid from it keeps its own copy until it is deleted too.
                      To have every copy we store deleted, including stored
                      agent session files, email{" "}
                      <a
                        href={`mailto:${LEGAL_ENTITY.supportEmail}`}
                        className="underline"
                      >
                        {LEGAL_ENTITY.supportEmail}
                      </a>
                      .
                    </li>
                  </ul>
                </div>

                <div>
                  <h3 className="text-xl font-medium text-foreground mb-3">
                    Access and deletion requests
                  </h3>
                  <p>
                    A member can unlink their Slack account at any time in
                    Settings → Integrations. A workspace admin can remove the
                    app from Slack, which deletes its tokens, linked accounts
                    and Slack settings. To get a copy of your Slack data, or to
                    have it deleted, including task history, email{" "}
                    <a
                      href={`mailto:${LEGAL_ENTITY.supportEmail}`}
                      className="underline"
                      data-testid="privacy-slack-contact"
                    >
                      {LEGAL_ENTITY.supportEmail}
                    </a>
                    . We reply within 2 business days and complete the request
                    within 14 business days.
                  </p>
                </div>
              </div>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-foreground mb-4">
                IV. How We Protect Information
              </h2>
              <ul className="list-disc ml-6 space-y-2">
                <li>Encryption in transit (SSL/TLS) and encryption at rest</li>
                <li>
                  Secure hosting infrastructure with firewalls, intrusion
                  detection, and access controls
                </li>
                <li>Strict least-privilege access policies</li>
                <li>Isolated and sandboxed execution environments for code</li>
                <li>
                  Ephemeral access: repository and code data used only during
                  active tasks
                </li>
                <li>
                  Encrypted storage and handling of all tokens and credentials
                </li>
              </ul>
              <p className="mt-4">
                No system is completely secure. In case of a breach, we will
                respond according to applicable legal requirements.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-foreground mb-4">
                V. Your Rights Regarding Personal Information
              </h2>
              <ul className="list-disc ml-6 space-y-2">
                <li>Access and update your account information</li>
                <li>
                  Request deletion of your account and associated personal data
                </li>
                <li>
                  Opt out of marketing communications via unsubscribe links or
                  contacting us
                </li>
              </ul>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-foreground mb-4">
                VI. Links to Other Websites
              </h2>
              <p>
                Our Services may include links to third-party websites. This
                Privacy Policy applies only to information collected by us. We
                encourage you to review their privacy practices independently.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-foreground mb-4">
                VII. Changes to This Privacy Policy
              </h2>
              <p>
                We may update this Privacy Policy over time. Any changes will be
                posted on this page with an updated "Effective Date." Please
                revisit this Privacy Policy periodically.
              </p>
            </section>

            <section>
              <h2 className="text-2xl font-semibold text-foreground mb-4">
                VIII. Contact Us
              </h2>
              <div className="bg-muted/30 p-6 rounded-lg border">
                <h3 className="font-semibold mb-3">Legal Department</h3>
                <div className="font-mono text-sm space-y-1">
                  <p>{LEGAL_ENTITY.name}</p>
                  <p>
                    Web:{" "}
                    <a href={LEGAL_ENTITY.site} className="underline">
                      {LEGAL_ENTITY.site}
                    </a>
                  </p>
                  <p>
                    Email:{" "}
                    <a
                      href={`mailto:${LEGAL_ENTITY.supportEmail}`}
                      className="underline"
                      data-testid="privacy-contact-email"
                    >
                      {LEGAL_ENTITY.supportEmail}
                    </a>
                  </p>
                </div>
              </div>
            </section>
          </div>
        </article>
      </main>
      <Footer />
    </div>
  );
}
