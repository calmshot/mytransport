import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("Deep links", () => {
  test("opening a stop reflects it in the URL", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");

    await page.getByPlaceholder("Search routes or stops…").fill("kl sentral");
    await page.getByTestId("stop-result").first().click();
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();

    await expect(page).toHaveURL(/feed=ktmb/);
    await expect(page).toHaveURL(/stop=19100/);
  });

  test("opening a route reflects it in the URL", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");

    // Search is scoped to the live feed, so browse Rapid Bus KL first.
    await page.locator("select").selectOption("prasarana-rapid-bus-kl");
    await page.getByPlaceholder("Search routes or stops…").fill("t851");
    await page.getByTestId("route-result").first().click();

    await expect(page).toHaveURL(/route=T8510/);
    await expect(page).toHaveURL(/feed=prasarana-rapid-bus-kl/);
    // The share button only appears once a view is open.
    await expect(page.getByTestId("share-link")).toBeVisible();
  });

  test("restores a stop view from a shared link", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/?feed=ktmb&stop=19100");

    // The stop panel is restored without any interaction.
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();
    await expect(page.getByTestId("share-link")).toBeVisible();
  });

  test("restores a route view from a shared link", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/?feed=prasarana-rapid-bus-kl&route=T8510");

    // A drawn route surfaces the Share affordance once restored.
    await expect(page.getByTestId("share-link")).toBeVisible();
    await expect(page).toHaveURL(/route=T8510/);
  });

  test("ignores an unknown feed in the URL", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/?feed=not-a-feed&stop=19100");

    // Nothing is opened; the empty home view remains.
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toHaveCount(0);
    await expect(page.getByTestId("share-link")).toHaveCount(0);
  });

  test("the Share button copies the current link", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await setupMocks(page);
    await page.goto("/");

    await page.getByPlaceholder("Search routes or stops…").fill("kl sentral");
    await page.getByTestId("stop-result").first().click();

    const share = page.getByTestId("share-link");
    await share.click();
    await expect(share).toContainText("Copied");

    const clipboard = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(clipboard).toContain("stop=19100");
  });
});
