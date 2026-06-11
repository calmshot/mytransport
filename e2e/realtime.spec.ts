import { test, expect } from "@playwright/test";
import { setupMocks, VEHICLES_BY_FEED } from "./mocks";

test.describe("Realtime vehicles", () => {
  test("renders a marker per vehicle for the default (rail) feed", async ({
    page,
  }) => {
    await setupMocks(page);
    await page.goto("/");

    const expected = VEHICLES_BY_FEED["ktmb"].length;
    await expect(page.locator(".veh-marker")).toHaveCount(expected);
    // Rail feed -> rail-styled icons.
    await expect(page.locator(".veh-icon.veh-rail")).toHaveCount(expected);
    await expect(page.locator(".veh-icon.veh-bus")).toHaveCount(0);
  });

  test("shows the live vehicle count", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.getByText(/\d+ vehicles? live/)).toContainText(
      `${VEHICLES_BY_FEED["ktmb"].length} vehicles live`,
    );
    await expect(page.getByText(/updated \d+s ago/)).toBeVisible();
  });

  test("switching to a bus feed swaps markers and icon style", async ({
    page,
  }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.locator(".veh-marker")).toHaveCount(
      VEHICLES_BY_FEED["ktmb"].length,
    );

    await page.locator("select").selectOption("prasarana-rapid-bus-kl");

    const busCount = VEHICLES_BY_FEED["prasarana-rapid-bus-kl"].length;
    await expect(page.locator(".veh-marker")).toHaveCount(busCount);
    await expect(page.locator(".veh-icon.veh-bus")).toHaveCount(busCount);
    await expect(page.locator(".veh-icon.veh-rail")).toHaveCount(0);
  });

  test("renders one marker per vehicle (direction is shown on the route, not the icon)", async ({
    page,
  }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.locator(".veh-marker")).toHaveCount(
      VEHICLES_BY_FEED["ktmb"].length,
    );
    // The per-vehicle heading arrow was removed in favour of route arrows.
    await expect(page.locator(".veh-dir")).toHaveCount(0);

    await page.locator("select").selectOption("prasarana-rapid-bus-kl");
    await expect(page.locator(".veh-marker")).toHaveCount(3);
    await expect(page.locator(".veh-dir")).toHaveCount(0);
  });

  test("highlights the selected vehicle marker", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.locator(".veh-marker").first()).toBeVisible();
    // Nothing highlighted until a vehicle is picked.
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(0);

    await page.locator(".veh-marker").first().click();
    // Exactly the clicked marker carries the highlight class.
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(1);

    // Closing the conditions panel clears the highlight again.
    await page
      .getByTestId("vehicle-status")
      .getByRole("button", { name: "Close vehicle status" })
      .click();
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(0);
  });

  test("clicking a marker shows its popup", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
    await page.locator(".veh-marker").first().click();
    await expect(page.locator(".maplibregl-popup")).toBeVisible();
    // KTMB first vehicle label + route from fixtures.
    await expect(page.locator(".maplibregl-popup")).toContainText("Train 1");
    await expect(page.locator(".maplibregl-popup")).toContainText("KTM1");
    // Speed is surfaced (fixture speed = 12 km/h).
    await expect(page.locator(".maplibregl-popup")).toContainText("12 km/h");
  });

  test("vehicle popup shows the next stop ahead", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
    await page.locator(".veh-marker").first().click();

    const popup = page.locator(".maplibregl-popup");
    await expect(popup).toBeVisible();
    // Next-stop line is resolved from /api/vehicles/next-stop (mocked).
    await expect(popup).toContainText("Next stop:");
    await expect(popup).toContainText("BANK NEGARA");
    await expect(popup).toContainText("~4 min");
  });

  test("clicking a marker loads that vehicle's route", async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.locator(".veh-marker")).toHaveCount(
      VEHICLES_BY_FEED["ktmb"].length,
    );
    // Train 1's routeId is KTM1 — clicking should request its route detail.
    const routeReq = page.waitForRequest(/\/api\/routes\/ktmb\/KTM1/);
    await page.locator(".veh-marker").first().click();
    await routeReq;
  });

  test("shows an approximate traffic status for the previewed route", async ({
    page,
  }) => {
    await setupMocks(page);
    await page.goto("/");
    await expect(page.locator(".veh-marker").first()).toBeVisible();
    // Previewing a route surfaces its live flow estimate (mocked "moderate").
    await page.locator(".veh-marker").first().click();

    const flow = page.getByTestId("route-flow");
    await expect(flow).toBeVisible();
    await expect(flow).toContainText("Traffic: Moderate");
    await expect(flow).toContainText("22 km/h");
  });

  test("shows a loading pill while a clicked vehicle's route loads", async ({
    page,
  }) => {
    await setupMocks(page);
    // Delay the route detail so the loading state is observable.
    await page.route("**/api/routes/**", async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ shape: [], stops: [] }),
      });
    });
    await page.goto("/");
    await expect(page.locator(".veh-marker").first()).toBeVisible();

    await page.locator(".veh-marker").first().click();

    const pill = page.getByTestId("map-loading");
    await expect(pill).toBeVisible();
    await expect(pill).toContainText("Loading route…");

    // Clears once the route resolves.
    await expect(pill).toHaveCount(0);
  });

  test("shows a message when a vehicle's route isn't in the data", async ({
    page,
  }) => {
    await setupMocks(page, { routeNotFound: true });
    await page.goto("/");
    await expect(page.locator(".veh-marker")).toHaveCount(
      VEHICLES_BY_FEED["ktmb"].length,
    );
    await page.locator(".veh-marker").first().click();
    await expect(page.getByTestId("route-msg")).toContainText(
      /isn.t in the schedule data/i,
    );
  });

  test("schedule-only feed shows no markers and an explanatory message", async ({
    page,
  }) => {
    await setupMocks(page);
    await page.goto("/");
    await page.locator("select").selectOption("prasarana-rapid-rail-kl");

    await expect(page.locator(".veh-marker")).toHaveCount(0);
    await expect(
      page.getByText(/No realtime feed for this service/i),
    ).toBeVisible();
  });

  test("shows the cached badge only when data is genuinely stale (>60s old)", async ({
    page,
  }) => {
    await setupMocks(page, {
      vehiclesOverride: (feedKey) => ({
        feedKey,
        vehicles: VEHICLES_BY_FEED[feedKey] ?? [],
        // 2 minutes old => should be flagged as cached.
        fetchedAt: Date.now() - 120_000,
        serverNow: Date.now(),
        stale: true,
      }),
    });
    await page.goto("/");
    await expect(page.getByText("cached", { exact: true })).toBeVisible();
  });

  test("does NOT show the cached badge for fresh data even if stale flag set", async ({
    page,
  }) => {
    await setupMocks(page, {
      vehiclesOverride: (feedKey) => ({
        feedKey,
        vehicles: VEHICLES_BY_FEED[feedKey] ?? [],
        fetchedAt: Date.now(), // fresh
        serverNow: Date.now(),
        stale: true,
      }),
    });
    await page.goto("/");
    await expect(page.locator(".veh-marker")).toHaveCount(
      VEHICLES_BY_FEED["ktmb"].length,
    );
    await expect(page.getByText("cached", { exact: true })).toHaveCount(0);
  });
});
