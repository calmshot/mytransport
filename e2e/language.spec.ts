import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("Language", () => {
  test.beforeEach(async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
  });

  test("defaults to English and toggles to Bahasa Malaysia", async ({
    page,
  }) => {
    // English by default (Playwright's locale is en-US).
    await expect(page.getByPlaceholder("Search routes or stops…")).toBeVisible();
    const toggle = page.getByTestId("lang-toggle");
    await expect(toggle).toHaveText("BM");

    await toggle.click();

    // UI chrome switches to Bahasa Malaysia.
    await expect(toggle).toHaveText("EN");
    await expect(
      page.getByPlaceholder("Cari laluan atau hentian…"),
    ).toBeVisible();
    await expect(page.getByTestId("near-me")).toContainText(
      "Hentian berhampiran",
    );
  });

  test("persists the chosen language across reloads", async ({ page }) => {
    await page.getByTestId("lang-toggle").click();
    await expect(
      page.getByPlaceholder("Cari laluan atau hentian…"),
    ).toBeVisible();

    await page.reload();

    // Still Bahasa Malaysia after a reload (restored from localStorage).
    await expect(page.getByTestId("lang-toggle")).toHaveText("EN");
    await expect(
      page.getByPlaceholder("Cari laluan atau hentian…"),
    ).toBeVisible();
  });

  test("translates the stop panel", async ({ page }) => {
    await page.getByTestId("lang-toggle").click();
    await page.getByPlaceholder("Cari laluan atau hentian…").fill("kl sentral");
    await page.getByTestId("stop-result").first().click();

    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();
    // "next arrivals" → "ketibaan seterusnya"
    await expect(
      page.getByText("KTMB (Rail) · ketibaan seterusnya"),
    ).toBeVisible();
  });
});
