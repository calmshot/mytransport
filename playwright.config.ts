import { defineConfig, devices } from "@playwright/test";

/**
 * E2E config for the transit UI.
 *
 * The specs mock all `/api/*` calls and the MapLibre style (see e2e/mocks.ts),
 * so they are deterministic and need neither the database, the rate-limited
 * data.gov.my API, nor external map tiles. They only require the Next.js dev
 * server to be running (Playwright starts it if it isn't already).
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // This suite is heavy (WebGL maps + fake camera per test); too many parallel
  // workers starves async browser callbacks (e.g. geolocation). Cap it.
  workers: process.env.CI ? 2 : 4,
  reporter: process.env.CI ? "github" : [["list"]],
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry",
    // Software WebGL so MapLibre initialises in headless Chromium, plus a fake
    // camera so the AR view's getUserMedia succeeds without real hardware.
    launchOptions: {
      args: [
        "--enable-unsafe-swiftshader",
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--ignore-gpu-blocklist",
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
      ],
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
