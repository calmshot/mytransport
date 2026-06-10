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

    // Each result advertises that it's tappable.
    const first = page.getByTestId("journey-result").first();
    await expect(first).toContainText(/show on map/i);

    await first.click();

    // Tapping gives clear feedback (pressed + "Showing on map") and draws the
    // route (the Share affordance appears for the open route view).
    await expect(first).toHaveAttribute("aria-pressed", "true");
    await expect(first).toContainText(/showing on map/i);
    await expect(page.getByTestId("share-link")).toBeVisible();
  });
});
