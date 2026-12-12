import { defineConfig } from '@playwright/test';

// What only a real browser can say: that what is asked of the API reaches the
// canvas. Use installed Chrome on the Mac and software WebGL on CI runners.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    channel: 'chrome',
    launchOptions: {
      args: [process.env.CI ? '--use-angle=swiftshader' : '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-webgl'],
    },
  },
});
