import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("PWA", () => {
  test("serves a valid, installable web app manifest", async ({ page }) => {
    const res = await page.request.get("/manifest.webmanifest");
    expect(res.ok()).toBeTruthy();
    const m = await res.json();
    expect(m.name).toBe("MY Transit Live");
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toBe("#2563eb");
    // Needs at least a 192px and a 512px icon to be installable.
    const sizes = (m.icons ?? []).map((i: { sizes: string }) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");

    const icon = await page.request.get("/icon-512.png");
    expect(icon.ok()).toBeTruthy();
    expect(icon.headers()["content-type"]).toContain("image/png");
  });

  test("links the manifest and theme-color in the document head", async ({
    page,
  }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
      "content",
      "#2563eb",
    );
  });

  test("renders a bilingual offline fallback page", async ({ page }) => {
    await page.goto("/offline");
    await expect(
      page.getByRole("heading", { name: /offline/i }),
    ).toBeVisible();
    // Bahasa Malaysia copy is present too.
    await expect(page.getByText(/luar talian/i)).toBeVisible();
  });

  test("serves the service worker", async ({ page }) => {
    const res = await page.request.get("/sw.js");
    expect(res.ok()).toBeTruthy();
    const body = await res.text();
    expect(body).toContain("addEventListener");
  });
});
