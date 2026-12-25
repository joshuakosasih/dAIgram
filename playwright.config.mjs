import { defineConfig } from '@playwright/test';

// Never attach these destructive fixture tests to an existing user's canvas.
const port = Number(process.env.CANVAS_TEST_PORT || 51910);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  fullyParallel: false,
  timeout: 30000,
  expect: { timeout: 10000 },
  use: {
    baseURL,
    browserName: 'chromium',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // The side panel starts open on a first visit, and shapes snap to each other; the tests place things by coordinates, so they start with neither.
    storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'daigram-canvas-panel', value: 'closed' }, { name: 'daigram-snap', value: 'off' }] }] },
  },
  webServer: {
    command: 'node dist/server.js',
    env: { HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'error', DAIGRAM_TUTORIAL: 'off', EXPRESS_SERVER_URL: baseURL },
    url: `${baseURL}/health`,
    reuseExistingServer: false,
    timeout: 15000,
  },
});
