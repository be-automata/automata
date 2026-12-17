import { expect, test } from "../support/fixtures";

// Spec R8: the Slack Marketplace needs a public landing page for the app.
test.describe("Slack landing page", () => {
  test("is public and has every section the listing needs", async ({
    page,
  }) => {
    const response = await page.goto("/slack");
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(/\/slack$/);

    await expect(
      page.getByRole("heading", { level: 1, name: "Automata for Slack" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "How it works in Slack" }),
    ).toBeVisible();
    await expect(page.getByTestId("slack-screenshot")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "What happens after you install" }),
    ).toBeVisible();
    await expect(page.getByTestId("slack-ai-notice")).toBeVisible();
    await expect(page.getByTestId("slack-privacy-link")).toHaveAttribute(
      "href",
      "/privacy#slack",
    );
    await expect(page.getByTestId("slack-support")).toHaveAttribute(
      "href",
      /^mailto:/,
    );

    // Add to Slack leaves the page: a signed-out visitor is redirected to the
    // home page (there is no return path to Settings after sign-in).
    await page.getByTestId("slack-install").click();
    await expect(page).not.toHaveURL(/\/slack$/);
  });
});
