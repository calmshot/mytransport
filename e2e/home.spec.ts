import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("Home / layout", () => {
  test.beforeEach(async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
  });

  test("renders the app header and tagline", async ({ page }) => {
    await expect(
      page.getByRole("heading", { name: "MY Transport Live" }),
    ).toBeVisible();
    await expect(
      page.getByText(/Malaysia public transport/i),
    ).toBeVisible();
  });

  test("renders the search input", async ({ page }) => {
    await expect(
      page.getByPlaceholder("Search routes or stops…"),
    ).toBeVisible();
  });

  test("initialises the MapLibre map", async ({ page }) => {
    await expect(page.locator(".maplibregl-map")).toBeVisible();
    // Navigation + geolocate controls are added by the app.
    await expect(page.locator(".maplibregl-ctrl-zoom-in")).toBeVisible();
    await expect(page.locator(".maplibregl-ctrl-geolocate")).toBeVisible();
  });

  test("feed selector lists feeds grouped by operator", async ({ page }) => {
    const select = page.locator("select");
    await expect(select).toBeVisible();
    await expect(select.locator("optgroup")).toHaveCount(3);
    for (const op of ["KTMB", "Prasarana", "BAS.MY"]) {
      await expect(select.locator(`optgroup[label="${op}"]`)).toHaveCount(1);
    }
    // Schedule-only feed is labelled as such in its option.
    await expect(
      select.locator("option", { hasText: "(schedule only)" }),
    ).toHaveCount(1);
  });

  test("defaults the active feed to the first realtime feed", async ({ page }) => {
    // First feed in fixtures with hasRealtime=true is KTMB.
    await expect(page.locator("select")).toHaveValue("ktmb");
  });
});
