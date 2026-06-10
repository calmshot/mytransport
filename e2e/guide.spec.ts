import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("User guide / onboarding", () => {
  test("shows automatically on first visit and remembers dismissal", async ({
    page,
  }) => {
    // markGuideSeen:false → simulate a genuine first visit (no flag set).
    await setupMocks(page, { markGuideSeen: false });

    await page.goto("/");

    const guide = page.getByTestId("user-guide");
    await expect(guide).toBeVisible();
    await expect(page.getByText("Welcome to MY Transport Live")).toBeVisible();
    await expect(page.getByText("Step 1 of 6")).toBeVisible();

    // Step through with Next.
    await page.getByTestId("guide-next").click();
    await expect(page.getByText("Step 2 of 6")).toBeVisible();

    // Jump to the last step and finish.
    for (let i = 0; i < 4; i++) await page.getByTestId("guide-next").click();
    await expect(page.getByText("Step 6 of 6")).toBeVisible();
    await page.getByTestId("guide-done").click();
    await expect(guide).toBeHidden();

    // Reload: it should not auto-show again.
    await page.reload();
    await expect(page.getByTestId("user-guide")).toBeHidden();
  });

  test("does not auto-show once seen, but the help button reopens it", async ({
    page,
  }) => {
    await setupMocks(page); // sets the "seen" flag
    await page.goto("/");

    await expect(page.getByTestId("user-guide")).toBeHidden();

    await page.getByTestId("open-guide").click();
    await expect(page.getByTestId("user-guide")).toBeVisible();
    await expect(page.getByText("Step 1 of 6")).toBeVisible();

    // Skip closes it.
    await page.getByTestId("guide-skip").click();
    await expect(page.getByTestId("user-guide")).toBeHidden();
  });

  test("on mobile the floating map button reopens the guide", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 }); // iPhone-ish
    await setupMocks(page); // sets the "seen" flag

    await page.goto("/");
    await expect(page.getByTestId("user-guide")).toBeHidden();

    // The floating "?" over the map is the mobile-visible entry point.
    const fab = page.getByTestId("open-guide-map");
    await expect(fab).toBeVisible();
    await fab.click();
    await expect(page.getByTestId("user-guide")).toBeVisible();
  });
});
