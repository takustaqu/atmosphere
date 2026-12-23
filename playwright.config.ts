import { defineConfig } from '@playwright/test';

// What only a real browser can say: that what is asked of the API reaches the
// canvas. Use installed Chrome on the Mac (Metal) or on Windows (Direct3D 11),
// and software WebGL on CI runners.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    channel: 'chrome',
    launchOptions: {
      args: [`--use-angle=${process.env.CI ? 'swiftshader' : process.platform === 'win32' ? 'd3d11' : 'metal'}`, '--ignore-gpu-blocklist', '--enable-webgl'],
    },
  },
});
