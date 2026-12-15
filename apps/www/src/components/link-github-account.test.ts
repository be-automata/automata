import { beforeEach, describe, expect, it, vi } from "vitest";

const linkSocial = vi.fn();
const signInSocial = vi.fn();

vi.mock("@/lib/auth-client", () => ({
  authClient: { linkSocial, signIn: { social: signInSocial } },
}));
vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("./magic-link-auth", () => ({ MagicLinkSignInButton: () => null }));

const { linkGithubAccount } = await import("./auth");

describe("linkGithubAccount", () => {
  beforeEach(() => {
    linkSocial.mockReset();
    signInSocial.mockReset();
  });

  // Regression: onboarding called signIn.social for an email/password user
  // (Kambista org owner, 2026-12-15). That signs in as whichever user owns the
  // GitHub identity instead of attaching GitHub to the current account, so the
  // "Connect GitHub Account" screen never cleared.
  it("links GitHub to the signed-in user and never signs in", async () => {
    await linkGithubAccount({ returnUrl: "/welcome" });

    expect(signInSocial).not.toHaveBeenCalled();
    expect(linkSocial).toHaveBeenCalledWith(
      {
        provider: "github",
        callbackURL: "/welcome",
        errorCallbackURL: "/welcome",
        scopes: ["repo", "workflow"],
      },
      expect.any(Object),
    );
  });

  it("drives the loading state around the request", async () => {
    const setLoading = vi.fn();
    linkSocial.mockImplementation(async (_body, opts) => {
      opts.onRequest({});
      opts.onResponse({});
    });

    await linkGithubAccount({ returnUrl: "/dashboard", setLoading });

    expect(setLoading.mock.calls).toEqual([[true], [false]]);
  });
});
