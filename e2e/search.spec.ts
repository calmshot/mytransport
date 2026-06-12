import { test, expect } from "@playwright/test";
import { setupMocks } from "./mocks";

test.describe("Search", () => {
  test.beforeEach(async ({ page }) => {
    await setupMocks(page);
    await page.goto("/");
  });

  test("does not search for fewer than 2 characters", async ({ page }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("k");
    // Give the debounce time to (not) fire.
    await page.waitForTimeout(500);
    await expect(page.getByText("Routes", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Stops", { exact: true })).toHaveCount(0);
  });

  test("shows route and stop results for a query", async ({ page }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");

    await expect(page.getByText("Routes", { exact: true })).toBeVisible();
    await expect(page.getByText("Stops", { exact: true })).toBeVisible();

    // Results are scoped to the active feed (default KTMB): its route + stop
    // appear, and the Rapid Bus route from another feed does NOT.
    await expect(page.getByText("Seremban Line")).toBeVisible();
    await expect(page.getByText("KL SENTRAL").first()).toBeVisible();
    await expect(page.getByText("KL Sentral ~ Parlimen")).toHaveCount(0);
  });

  test("search results follow the selected live feed", async ({ page }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    // Default feed (KTMB): its route shows, the bus route does not.
    await expect(page.getByText("Seremban Line")).toBeVisible();
    await expect(page.getByText("KL Sentral ~ Parlimen")).toHaveCount(0);

    // Switch the live feed to Rapid Bus KL → results re-scope to that feed.
    await page.locator("select").selectOption("prasarana-rapid-bus-kl");
    await expect(page.getByText("KL Sentral ~ Parlimen")).toBeVisible();
    await expect(page.getByText("Seremban Line")).toHaveCount(0);
    // BANK NEGARA (KTMB-only stop) is no longer offered either.
    await expect(page.getByText("BANK NEGARA")).toHaveCount(0);
  });

  test("clicking a route result requests route detail and sets the active feed", async ({
    page,
  }) => {
    // Browse the Rapid Bus KL feed so its route is in scope.
    await page.locator("select").selectOption("prasarana-rapid-bus-kl");
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await expect(page.getByText("KL Sentral ~ Parlimen")).toBeVisible();

    const routeReq = page.waitForRequest(/\/api\/routes\/.+/);
    await page.getByRole("button", { name: /KL Sentral ~ Parlimen/ }).click();
    await routeReq;

    // Route belongs to the Rapid Bus KL feed, so the active feed stays on it.
    await expect(page.locator("select")).toHaveValue("prasarana-rapid-bus-kl");
  });

  test("offers destination variants (short-turns) and redraws on pick", async ({
    page,
  }) => {
    // A route that runs the full line plus a short-turn terminating early.
    await page.route("**/api/routes/**", (route) => {
      const trip = new URL(route.request().url()).searchParams.get("trip");
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          feedKey: "ktmb",
          route: { feedKey: "ktmb", routeId: "KTM1", shortName: "KTM1", longName: "Seremban Line", type: 2, color: null },
          shape: [],
          stops: [
            { stopId: "s1", name: "BATU CAVES", lat: 3.2378, lon: 101.6812, seq: 1 },
            { stopId: "s2", name: "KL SENTRAL", lat: 3.1342, lon: 101.6861, seq: 2 },
            { stopId: "s3", name: "SEREMBAN", lat: 2.7258, lon: 101.9424, seq: 3 },
          ],
          flow: { level: "unknown", avgKmh: null, sample: 0 },
          variants: [
            { tripId: "full", origin: "BATU CAVES", destination: "SEREMBAN", stops: 27 },
            { tripId: "short", origin: "BATU CAVES", destination: "MIDVALLEY", stops: 10 },
          ],
          selectedTripId: trip ?? "full",
        }),
      });
    });

    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("seremban");
    await page.getByTestId("route-result").first().click();

    const picker = page.getByTestId("route-variants");
    await expect(picker).toBeVisible();
    const chips = picker.getByTestId("route-variant");
    await expect(chips).toHaveCount(2);
    await expect(chips.filter({ hasText: "SEREMBAN" })).toHaveAttribute("aria-pressed", "true");

    // Pick the short-turn → it refetches with ?trip= and becomes the active one.
    const tripReq = page.waitForRequest(/\/api\/routes\/.+[?&]trip=short/);
    await chips.filter({ hasText: "MIDVALLEY" }).click();
    await tripReq;
    await expect(chips.filter({ hasText: "MIDVALLEY" })).toHaveAttribute("aria-pressed", "true");
    await expect(chips.filter({ hasText: "SEREMBAN" })).toHaveAttribute("aria-pressed", "false");
  });

  test("clicking a stop result pins the stop and selects its feed", async ({
    page,
  }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");

    // First stop result is the KTMB KL SENTRAL stop.
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();

    await expect(page.locator("select")).toHaveValue("ktmb");
    // A location pin is dropped at the stop.
    await expect(page.locator(".stop-pin")).toHaveCount(1);
  });

  test("clicking a stop shows its upcoming scheduled departures", async ({
    page,
  }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();

    // Stop name heading + only the two future departures (11:30 is filtered).
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();
    await expect(page.getByTestId("departure-row")).toHaveCount(2);
    await expect(page.getByText("12:15").first()).toBeVisible();
    await expect(page.getByText("12:45")).toBeVisible();
    // Live arrival countdown (now=12:00, arrivals 12:15/12:45).
    await expect(page.getByText("in 15 min").first()).toBeVisible();
    // Prominent "Next" hero highlights the soonest departure.
    const hero = page.getByTestId("next-arrival");
    await expect(hero).toBeVisible();
    await expect(hero).toContainText("Next");
    await expect(hero).toContainText("in 15 min");
    // Approximate live ETA from vehicle positions, with direction.
    await expect(page.getByTestId("eta-row")).toHaveCount(1);
    await expect(page.getByText("~3 min")).toBeVisible();
    await expect(page.getByText("→ Pulau Sebang")).toBeVisible();
    // KTMB open data is partial, so a caveat is shown.
    await expect(page.getByTestId("partial-schedule-note")).toBeVisible();

    // Clearing the stop hides the panel.
    await page.getByRole("button", { name: "Clear stop" }).click();
    await expect(page.getByTestId("departure-row")).toHaveCount(0);
  });

  test("lists the routes serving a stop and draws one on tap", async ({
    page,
  }) => {
    await page.getByPlaceholder("Search routes or stops…").fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();

    // The routes serving this stop are shown as tappable chips.
    const chips = page.getByTestId("stop-routes");
    await expect(chips).toBeVisible();
    const chip = chips.getByTestId("stop-route").first();
    await expect(chip).toContainText("KTM1");

    // Tapping a route draws it (Share appears) and keeps the stop panel open.
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("share-link")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();
  });

  test("previewing a live vehicle's route from a stop draws it on the map", async ({
    page,
  }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();

    // Live approaching-vehicle row is tappable to preview its route.
    const preview = page.getByTestId("eta-preview").first();
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("View route");

    const routeReq = page.waitForRequest(/\/api\/routes\/.+/);
    await preview.click();
    await routeReq;

    // Row reflects that its route is now shown, and the stop panel stays open.
    await expect(preview).toContainText("Showing route — tap to hide");
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();
    // The approaching vehicle is highlighted on the map.
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(1);

    // Tapping the active row again toggles the preview off.
    await preview.click();
    await expect(preview).toContainText("View route");
    // …and clears the map highlight.
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(0);
  });

  test("two directions of one route preview independently", async ({ page }) => {
    // Same route, two directions (the ETA endpoint dedupes per route+direction),
    // each carrying its own shapeId so the preview can draw that direction.
    await page.route("**/api/stops/*/*/eta", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          feedKey: "ktmb",
          stopId: "19100",
          etas: [
            { routeId: "KTM1", label: "KTM1", headsign: "Pulau Sebang", vehicleId: "T001", distM: 800, etaMin: 3, shapeId: "shp_south" },
            { routeId: "KTM1", label: "KTM1", headsign: "Batu Caves", vehicleId: "T009", distM: 1500, etaMin: 6, shapeId: "shp_north" },
          ],
        }),
      }),
    );

    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();

    const rows = page.getByTestId("eta-preview");
    await expect(rows).toHaveCount(2);

    // Each direction requests its OWN shape, and only the tapped row highlights.
    const southReq = page.waitForRequest(/\/api\/routes\/.+\?shape=shp_south/);
    await rows.first().click();
    await southReq;
    await expect(rows.first()).toContainText("Showing route — tap to hide");
    await expect(rows.nth(1)).toContainText("View route");

    const northReq = page.waitForRequest(/\/api\/routes\/.+\?shape=shp_north/);
    await rows.nth(1).click();
    await northReq;
    await expect(rows.nth(1)).toContainText("Showing route — tap to hide");
    await expect(rows.first()).toContainText("View route");
  });

  test("switching live-ETA previews moves the map highlight to the new vehicle", async ({
    page,
  }) => {
    // Two approaching vehicles at the stop, each a marker on the map (T001, T002).
    await page.route("**/api/stops/*/*/eta", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          feedKey: "ktmb",
          stopId: "19100",
          etas: [
            { routeId: "KTM1", label: "KTM1", headsign: "Pulau Sebang", vehicleId: "T001", distM: 800, etaMin: 3, shapeId: "shp_south" },
            { routeId: "KTM2", label: "KTM2", headsign: "Padang Besar", vehicleId: "T002", distM: 1500, etaMin: 6, shapeId: "shp_north" },
          ],
        }),
      }),
    );

    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page.getByRole("button", { name: /KL SENTRAL/ }).first().click();

    const rows = page.getByTestId("eta-preview");
    await expect(rows).toHaveCount(2);

    // First preview highlights its vehicle (T001).
    await rows.first().click();
    await expect(
      page.locator('.veh-marker.veh-selected[data-vehicle-id="T001"]'),
    ).toHaveCount(1);
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(1);

    // Switching to the other preview moves the highlight to its vehicle (T002).
    await rows.nth(1).click();
    await expect(
      page.locator('.veh-marker.veh-selected[data-vehicle-id="T002"]'),
    ).toHaveCount(1);
    await expect(
      page.locator('.veh-marker.veh-selected[data-vehicle-id="T001"]'),
    ).toHaveCount(0);
    await expect(page.locator(".veh-marker.veh-selected")).toHaveCount(1);
  });

  test("a schedule preview re-highlights even after a marker was selected", async ({
    page,
  }) => {
    // Regression: tapping a vehicle marker sets a "selected vehicle" that used to
    // shadow later schedule previews, so the highlight got stuck on the first one.
    await page.route("**/api/stops/*/*/eta", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          feedKey: "ktmb",
          stopId: "19100",
          etas: [
            { routeId: "KTM2", label: "KTM2", headsign: "Padang Besar", vehicleId: "T002", distM: 1500, etaMin: 6, shapeId: "shp_north" },
          ],
        }),
      }),
    );

    // Select a vehicle by tapping its marker (this sets the shadowing state).
    await page.locator('.veh-marker[data-vehicle-id="T001"]').click();
    await expect(
      page.locator('.veh-marker.veh-selected[data-vehicle-id="T001"]'),
    ).toHaveCount(1);

    // Now open a stop and preview a DIFFERENT approaching vehicle.
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page.getByRole("button", { name: /KL SENTRAL/ }).first().click();
    await page.getByTestId("eta-preview").first().click();

    // The highlight moves to the previewed vehicle (T002), not stuck on T001.
    await expect(
      page.locator('.veh-marker.veh-selected[data-vehicle-id="T002"]'),
    ).toHaveCount(1);
    await expect(
      page.locator('.veh-marker.veh-selected[data-vehicle-id="T001"]'),
    ).toHaveCount(0);
  });

  test("a headway-based (metro) stop shows next-train timings and a note", async ({
    page,
  }) => {
    // Simulate Rapid Rail KL: the API expands frequencies.txt into concrete
    // upcoming departures and flags the stop as headwayBased.
    await page.route(
      (url) =>
        /\/api\/stops\/[^/]+\/[^/]+$/.test(url.pathname) &&
        !url.pathname.endsWith("/eta"),
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            feedKey: "ktmb",
            feedName: "Rapid Rail KL (LRT/MRT/Monorail)",
            stop: { feedKey: "ktmb", stopId: "19100", name: "KL SENTRAL", lat: 3.134167, lon: 101.686111 },
            now: "12:00:00",
            serviceFiltered: true,
            headwayBased: true,
            routes: [{ feedKey: "ktmb", routeId: "AGL", shortName: "AGL", longName: "Ampang Line", type: 1, color: null }],
            departures: [
              { tripId: "AGL_w_0", arrival: "12:03:00", departure: "12:03:00", routeId: "AGL", headsign: "Sentul Timur", route: { shortName: "AGL", longName: "Ampang Line" } },
              { tripId: "AGL_w_0", arrival: "12:06:00", departure: "12:06:00", routeId: "AGL", headsign: "Sentul Timur", route: { shortName: "AGL", longName: "Ampang Line" } },
              { tripId: "AGL_w_0", arrival: "12:09:00", departure: "12:09:00", routeId: "AGL", headsign: "Sentul Timur", route: { shortName: "AGL", longName: "Ampang Line" } },
            ],
          }),
        }),
    );

    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page.getByRole("button", { name: /KL SENTRAL/ }).first().click();

    // Expanded headway departures appear with live countdowns…
    const rows = page.getByTestId("departure-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText(/in \d+ min/);
    // …and the panel explains these are frequency/headway estimates.
    await expect(
      page.getByText(/frequency \(headway\) timetable/i),
    ).toBeVisible();
  });

  test("departure rows show the route code, not the internal route_id", async ({
    page,
  }) => {
    // Mimic the MRT-feeder feed: short_name is null and the human route code
    // ("T567") lives in long_name, while route_id is a long internal number.
    // Override only the stop-detail path (one id segment) so the .../eta mock
    // (two segments) still applies.
    await page.route("**/api/stops/ktmb/*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          feedKey: "ktmb",
          feedName: "KTMB (Rail)",
          stop: { feedKey: "ktmb", stopId: "19100", name: "KL SENTRAL", lat: 3.1342, lon: 101.6861 },
          now: "12:00:00",
          serviceFiltered: true,
          routes: [{ feedKey: "ktmb", routeId: "30000168", shortName: null, longName: "T567", type: 3, color: null }],
          departures: [
            {
              tripId: "tx",
              arrival: "12:30:00",
              departure: "12:30:00",
              routeId: "30000168",
              headsign: "MRT UPM - TAMAN SRI SERDANG",
              route: { feedKey: "ktmb", routeId: "30000168", shortName: null, longName: "T567", type: 3, color: null },
            },
          ],
        }),
      }),
    );

    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();

    const row = page.getByTestId("departure-row").first();
    await expect(row).toContainText("T567");
    await expect(row).not.toContainText("30000168");
  });

  test("collapses duplicate departures at the same time", async ({ page }) => {
    // Same route/direction/time listed twice (e.g. duplicate service variants)
    // plus one distinct departure -> the list should show two rows, not three.
    await page.route("**/api/stops/ktmb/*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          feedKey: "ktmb",
          feedName: "KTMB (Rail)",
          stop: { feedKey: "ktmb", stopId: "19100", name: "KL SENTRAL", lat: 3.1342, lon: 101.6861 },
          now: "12:00:00",
          serviceFiltered: true,
          routes: [{ feedKey: "ktmb", routeId: "KTM1", shortName: "KTM1", longName: "Seremban Line", type: 2, color: null }],
          departures: [
            { tripId: "a1", arrival: "12:15:00", departure: "12:15:00", routeId: "KTM1", headsign: "Pulau Sebang", route: { shortName: "KTM1", longName: "Seremban Line" } },
            { tripId: "a2", arrival: "12:15:00", departure: "12:15:00", routeId: "KTM1", headsign: "Pulau Sebang", route: { shortName: "KTM1", longName: "Seremban Line" } },
            { tripId: "a3", arrival: "12:45:00", departure: "12:45:00", routeId: "KTM1", headsign: "Batu Caves", route: { shortName: "KTM1", longName: "Seremban Line" } },
          ],
        }),
      }),
    );

    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();

    await expect(page.getByTestId("departure-row")).toHaveCount(2);
  });

  test("clearing the query removes results", async ({ page }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await expect(page.getByText("Seremban Line")).toBeVisible();

    await input.fill("");
    await expect(page.getByText("Seremban Line")).toHaveCount(0);
  });

  test("shows a hint and remembers recently opened items", async ({ page }) => {
    // Empty state shows a hint before anything has been opened.
    await expect(
      page.getByText(/tap a moving vehicle on the map/i),
    ).toBeVisible();

    // Open a stop, then clear the query -> it appears under "Recent".
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();
    await page.getByTestId("clear-search").click();

    const recents = page.getByTestId("recents");
    await expect(recents).toBeVisible();
    await expect(recents.getByTestId("recent-item").first()).toContainText(
      "KL SENTRAL",
    );

    // Tapping a recent reopens it.
    await recents.getByTestId("recent-item").first().click();
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();
  });

  test("collapses the Recent section and remembers it across reloads", async ({
    page,
  }) => {
    // Seed a recent, then return to the empty home view.
    await page.getByPlaceholder("Search routes or stops…").fill("kl sentral");
    await page
      .getByRole("button", { name: /KL SENTRAL/ })
      .first()
      .click();
    await page.getByTestId("clear-search").click();
    await expect(page.getByTestId("recents")).toBeVisible();

    // Collapsing the header hides the list (so it stops pushing content down).
    await page.getByTestId("recent-header").click();
    await expect(page.getByTestId("recents")).toHaveCount(0);
    // The header itself stays so it can be expanded again.
    await expect(page.getByTestId("recent-header")).toBeVisible();

    // The collapsed preference survives a reload.
    await page.reload();
    await expect(page.getByTestId("recent-header")).toBeVisible();
    await expect(page.getByTestId("recents")).toHaveCount(0);

    // Expanding restores the list.
    await page.getByTestId("recent-header").click();
    await expect(page.getByTestId("recents")).toBeVisible();
  });

  test("stars a stop and surfaces it under Favourites", async ({ page }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");

    // Star the first stop result via its row's star toggle.
    const firstStopRow = page
      .locator("li", { has: page.getByTestId("stop-result") })
      .first();
    await firstStopRow.getByTestId("fav-toggle").click();

    // Clearing the search reveals the Favourites section with the stop.
    await page.getByTestId("clear-search").click();
    const favourites = page.getByTestId("favourites");
    await expect(favourites).toBeVisible();
    await expect(
      favourites.getByTestId("favourite-item").first(),
    ).toContainText("KL SENTRAL");

    // Tapping a favourite reopens it.
    await favourites.getByTestId("favourite-item").first().click();
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();

    // Unstarring from the Favourites row removes it from the list.
    await favourites.getByTestId("fav-toggle").first().click();
    await expect(page.getByTestId("favourites")).toHaveCount(0);
  });

  test("lists stops near the user's location", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 3.134, longitude: 101.686 });

    await page.getByTestId("near-me").click();

    const nearby = page.getByTestId("nearby");
    await expect(nearby).toBeVisible();
    const items = nearby.getByTestId("nearby-item");
    // Scoped to the active feed (default KTMB): only its two stops.
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText("KL SENTRAL");
    await expect(items.first()).toContainText("120 m");
    // The Rapid Bus stop from another feed is excluded.
    await expect(nearby.getByText("MUZIUM NEGARA")).toHaveCount(0);

    // Tapping a nearby stop opens its details.
    await items.first().click();
    await expect(
      page.getByRole("heading", { name: "KL SENTRAL" }),
    ).toBeVisible();
  });

  test("stops near me follow the selected live feed", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 3.134, longitude: 101.686 });

    // Browse the Rapid Bus KL feed → near-me returns only that feed's stop.
    await page.locator("select").selectOption("prasarana-rapid-bus-kl");
    await page.getByTestId("near-me").click();

    const items = page.getByTestId("nearby").getByTestId("nearby-item");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText("MUZIUM NEGARA");
    await expect(page.getByText("KL SENTRAL")).toHaveCount(0);
  });

  test("the clear button empties the search box and results", async ({
    page,
  }) => {
    const input = page.getByPlaceholder("Search routes or stops…");
    // No clear button until there's text.
    await expect(page.getByTestId("clear-search")).toHaveCount(0);

    await input.fill("kl sentral");
    await expect(page.getByText("Seremban Line")).toBeVisible();

    await page.getByTestId("clear-search").click();
    await expect(input).toHaveValue("");
    await expect(page.getByText("Seremban Line")).toHaveCount(0);
    await expect(page.getByTestId("clear-search")).toHaveCount(0);
  });

  test("shows a loading spinner on the clicked result while it opens", async ({
    page,
  }) => {
    // Delay the route-detail response so the transient loading state is
    // observable (registered after setupMocks, so it takes precedence).
    await page.route("**/api/routes/**", async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ shape: [], stops: [] }),
      });
    });

    const input = page.getByPlaceholder("Search routes or stops…");
    await input.fill("kl sentral");
    const btn = page.getByTestId("route-result").first();
    await expect(btn).toBeVisible();

    await btn.click();

    // Immediate feedback: spinner + busy state + loading label.
    await expect(page.getByTestId("result-spinner")).toBeVisible();
    await expect(btn).toHaveAttribute("aria-busy", "true");
    await expect(page.getByText("Loading route…")).toBeVisible();

    // Once loaded, the spinner disappears.
    await expect(page.getByTestId("result-spinner")).toHaveCount(0);
    await expect(btn).toHaveAttribute("aria-busy", "false");
  });
});
