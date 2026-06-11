import { test, expect } from "@playwright/test";
import { setupMocks, VEHICLES_BY_FEED } from "./mocks";

// Pin the user near KL Sentral. With the KTMB fixture, "Train 1" (~0.76 km away)
// is within the default 1 km radius and "Train 2" (Penang) is far away.
test.use({
  permissions: ["geolocation"],
  geolocation: { latitude: 3.1339, longitude: 101.6869 },
});

test.describe("AR view", () => {
  test.beforeEach(async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
    // Wait until the default feed's vehicles have loaded.
    await expect(page.locator(".veh-marker")).toHaveCount(
      VEHICLES_BY_FEED["ktmb"].length,
    );
  });

  test("opens the AR dialog with a camera video and closes again", async ({
    page,
  }) => {
    await page.getByRole("button", { name: /AR View/ }).click();

    const dialog = page.getByRole("dialog", { name: "AR transit view" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("video")).toBeVisible();

    await dialog.getByRole("button", { name: "Close AR view" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("lists vehicles within the selected radius (compass fallback)", async ({
    page,
  }) => {
    await page.getByRole("button", { name: /AR View/ }).click();
    const dialog = page.getByRole("dialog", { name: "AR transit view" });

    // No device orientation in headless => fallback list is shown. Allow time
    // for the geolocation watch to deliver the first position.
    await expect(dialog.getByTestId("ar-status")).toContainText(/within/i, {
      timeout: 15_000,
    });
    // Default 1 km radius => Train 1 only.
    await expect(dialog.getByTestId("ar-list-item")).toHaveCount(1);

    // Shrinking the radius to 500 m drops it out of range.
    await dialog.getByRole("button", { name: "500m" }).click();
    await expect(dialog.getByTestId("ar-list-item")).toHaveCount(0);
    await expect(dialog.getByText("No vehicles within range.")).toBeVisible();

    // Widening to 2 km brings it back.
    await dialog.getByRole("button", { name: "2km" }).click();
    await expect(dialog.getByTestId("ar-list-item")).toHaveCount(1);
  });

  test("tapping an AR vehicle opens its details like the map", async ({
    page,
  }) => {
    await page.getByRole("button", { name: /AR View/ }).click();
    const dialog = page.getByRole("dialog", { name: "AR transit view" });
    await expect(dialog.getByTestId("ar-list-item")).toHaveCount(1, {
      timeout: 15_000,
    });

    // Tapping the vehicle loads its route and shows the conditions panel,
    // exactly like clicking the marker on the map.
    const routeReq = page.waitForRequest(/\/api\/routes\/ktmb\/KTM1/);
    await dialog.getByTestId("ar-list-item").first().click();
    await routeReq;

    // AR closes to reveal the map details.
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("vehicle-status")).toContainText(
      "Conditions on Train 1",
    );
    // The selected vehicle is highlighted on the map.
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(1);
  });
});
