import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("Community vehicle status", () => {
  test.beforeEach(async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
  });

  test("reports and tallies community conditions for a vehicle", async ({
    page,
  }) => {
    // Tap a live vehicle to open its status panel.
    await expect(page.locator(".veh-marker").first()).toBeVisible();
    await page.locator(".veh-marker").first().click();

    const panel = page.getByTestId("vehicle-status");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(/No reports yet/i);

    // Report "Crowded" — it should appear as a tally with one vote.
    const crowded = panel.locator('[data-testid="status-vote"][data-status="crowded"]');
    await crowded.click();

    await expect(panel.getByTestId("status-tally")).toHaveCount(1);
    await expect(panel.getByTestId("status-votes").first()).toContainText(
      "1 vote",
    );
    // The chip is now marked as voted (but can be tapped again to undo).
    await expect(crowded).toHaveAttribute("aria-pressed", "true");
    await expect(crowded).toBeEnabled();

    // A second, different condition adds another tally.
    await panel
      .locator('[data-testid="status-vote"][data-status="traffic"]')
      .click();
    await expect(panel.getByTestId("status-tally")).toHaveCount(2);
  });

  test("undoes a vote when the voted chip is tapped again", async ({
    page,
  }) => {
    await page.locator(".veh-marker").first().click();
    const panel = page.getByTestId("vehicle-status");
    const crowded = panel.locator(
      '[data-testid="status-vote"][data-status="crowded"]',
    );

    // Report, then undo by tapping the same chip again.
    await crowded.click();
    await expect(panel.getByTestId("status-tally")).toHaveCount(1);
    await expect(crowded).toHaveAttribute("aria-pressed", "true");

    await crowded.click();
    // The tally is removed and the chip reverts to un-voted.
    await expect(panel.getByTestId("status-tally")).toHaveCount(0);
    await expect(panel).toContainText(/No reports yet/i);
    await expect(crowded).toHaveAttribute("aria-pressed", "false");

    // Undo persists across reopening the panel.
    await panel.getByRole("button", { name: "Close vehicle status" }).click();
    await page.locator(".veh-marker").first().click();
    const reopened = page.getByTestId("vehicle-status");
    await expect(reopened.getByTestId("status-tally")).toHaveCount(0);
    await expect(
      reopened.locator('[data-testid="status-vote"][data-status="crowded"]'),
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("remembers this device's vote after reopening", async ({ page }) => {
    await page.locator(".veh-marker").first().click();
    const panel = page.getByTestId("vehicle-status");
    await panel
      .locator('[data-testid="status-vote"][data-status="crowded"]')
      .click();
    await expect(panel.getByTestId("status-votes").first()).toContainText(
      "1 vote",
    );

    // Close and reopen the same vehicle.
    await panel.getByRole("button", { name: "Close vehicle status" }).click();
    await expect(page.getByTestId("vehicle-status")).toHaveCount(0);
    await page.locator(".veh-marker").first().click();

    const reopened = page.getByTestId("vehicle-status");
    // The prior vote persists (tally + already-voted chip).
    await expect(reopened.getByTestId("status-votes").first()).toContainText(
      "1 vote",
    );
    await expect(
      reopened.locator('[data-testid="status-vote"][data-status="crowded"]'),
    ).toHaveAttribute("aria-pressed", "true");
  });

  test("shows reported conditions in the vehicle's map popup", async ({
    page,
  }) => {
    await expect(page.locator(".veh-marker").first()).toBeVisible();
    // Seed a community report for the first vehicle (KTMB T001) via page JS so
    // it goes through the mocked endpoint.
    await page.evaluate(() =>
      fetch("/api/community", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feed: "ktmb", vehicle: "T001", status: "crowded" }),
      }),
    );

    await page.locator(".veh-marker").first().click();

    const popup = page.locator(".maplibregl-popup");
    await expect(popup).toBeVisible();
    await expect(popup).toContainText("Conditions");
    await expect(popup).toContainText("Crowded");
  });
});
