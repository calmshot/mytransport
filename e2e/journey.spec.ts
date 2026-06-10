import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("Journey planner", () => {
  test.beforeEach(async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
  });

  test("finds direct trips between two stops", async ({ page }) => {
    // Open the (collapsed) planner.
    await page.getByTestId("journey-toggle").click();
    await expect(page.getByTestId("journey-panel")).toBeVisible();

    // Pick an origin stop.
    await page.getByTestId("journey-from-input").fill("kl sentral");
    await page
      .getByTestId("journey-from-results")
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();

    // Pick a destination stop (scoped to the origin's network).
    await page.getByTestId("journey-to-input").fill("bank");
    await page
      .getByTestId("journey-to-results")
      .getByRole("button", { name: /BANK NEGARA/ })
      .click();

    await page.getByTestId("journey-find").click();

    const results = page.getByTestId("journey-results");
    await expect(results).toBeVisible();
    await expect(page.getByTestId("journey-result")).toHaveCount(2);
    await expect(results.getByTestId("journey-result").first()).toContainText(
      "KTM1",
    );
    await expect(results.getByTestId("journey-result").first()).toContainText(
      "12:15",
    );
    await expect(results.getByTestId("journey-result").first()).toContainText(
      "8 min",
    );
  });

  test("tapping a result draws the route on the map", async ({ page }) => {
    await page.getByTestId("journey-toggle").click();
    await page.getByTestId("journey-from-input").fill("kl sentral");
    await page
      .getByTestId("journey-from-results")
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();
    await page.getByTestId("journey-to-input").fill("bank");
    await page
      .getByTestId("journey-to-results")
      .getByRole("button", { name: /BANK NEGARA/ })
      .click();
    await page.getByTestId("journey-find").click();

    await page.getByTestId("journey-result").first().click();

    // Drawing a route surfaces the Share affordance (a route view is open).
    await expect(page.getByTestId("share-link")).toBeVisible();
  });
});
