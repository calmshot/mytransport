import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

// Grant geolocation and pin a fixed position so the GeolocateControl behaves
// deterministically (KL Sentral-ish coordinates).
test.use({
  permissions: ["geolocation"],
  geolocation: { latitude: 3.1339, longitude: 101.6869 },
});

test.describe("User geolocation", () => {
  test("exposes a locate-me control", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.locator(".maplibregl-ctrl-geolocate")).toBeVisible();
  });

  test("auto-snaps to the user position on load (shows the location dot)", async ({
    page,
  }) => {
    await setupMocks(page);
    await page.goto("/");

    // The app auto-triggers the GeolocateControl on map load; with permission
    // granted and a fixed position, MapLibre renders the user-location dot.
    await expect(page.locator(".maplibregl-user-location-dot")).toBeVisible({
      timeout: 15_000,
    });
  });
});
