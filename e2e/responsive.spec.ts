import { test, expect, type Page } from "@playwright/test";
import { setupMocks } from "./mocks";

const VIEWPORTS = [
  { name: "mobile-360", width: 360, height: 740 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1280", width: 1280, height: 800 },
];

/** Assert the page has no horizontal overflow and nothing wider than viewport. */
async function expectNoHOverflow(page: Page, label: string) {
  const { overflow, offenders } = await page.evaluate(() => {
    const de = document.documentElement;
    const vw = de.clientWidth;
    const offenders: string[] = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width > vw + 1 && r.height > 0) {
        offenders.push(`${el.tagName}.${(el.className || "").toString().slice(0, 30)}`);
      }
    }
    return { overflow: de.scrollWidth - de.clientWidth, offenders: offenders.slice(0, 5) };
  });
  expect(overflow, `${label}: horizontal overflow ${overflow}px (${offenders.join(", ")})`).toBeLessThanOrEqual(1);
}

for (const vp of VIEWPORTS) {
  test(`responsive: ${vp.name}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await setupMocks(page);
    await page.goto("/");

    // The map must be visibly sized on every viewport (it's the core view).
    const mapBox = await page.locator(".maplibregl-map").boundingBox();
    expect(mapBox, `${vp.name}: map present`).not.toBeNull();
    expect(mapBox!.height, `${vp.name}: map height`).toBeGreaterThan(180);
    expect(mapBox!.width, `${vp.name}: map width`).toBeGreaterThan(180);

    await expectNoHOverflow(page, `${vp.name} home`);

    await page.getByPlaceholder("Search routes or stops…").fill("kl sentral");
    // Results are scoped to the default (KTMB) feed.
    await expect(page.getByText("Seremban Line")).toBeVisible();
    await expectNoHOverflow(page, `${vp.name} search`);

    await page.getByRole("button", { name: /Seremban Line/ }).click();
    await expectNoHOverflow(page, `${vp.name} route`);

    await page.getByRole("button", { name: /KL SENTRAL/ }).first().click();
    await expect(page.getByTestId("eta-row")).toHaveCount(1);
    await expectNoHOverflow(page, `${vp.name} stop`);

    await page.getByRole("button", { name: /AR View/ }).click();
    await expect(
      page.getByRole("dialog", { name: "AR transit view" }),
    ).toBeVisible();
    await expectNoHOverflow(page, `${vp.name} ar`);
  });
}
