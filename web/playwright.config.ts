import { defineConfig } from '@playwright/test';

const port = Number(process.env['ATLAS_E2E_PORT'] || process.env['ATLAS_WEB_PORT'] || 47343);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid E2E port');
const publicSite = process.env['ATLAS_E2E_PUBLIC'] === '1';
const fullTrace = publicSite || process.env['CI'] || process.env['ATLAS_E2E_FULL_TRACE'] === '1';
const build = process.env['ATLAS_E2E_BUILT'] === '1' ? '' : 'npm run build:e2e && ';
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './e2e',
  ...(publicSite
    ? { testMatch: ['public-catalogue.spec.ts', 'legal.spec.ts'] }
    : {
        // Playwright releases trace scratch when a worker exits. Axe records large evaluations,
        // so run its suite in fresh workers under the same global two-worker limit.
        projects: [
          { testIgnore: ['a11y.spec.ts', 'public-catalogue.spec.ts'] },
          { testMatch: 'a11y.spec.ts' },
        ],
      }),
  workers: 2,
  timeout: 30_000,
  fullyParallel: true,
  use: {
    baseURL,
    browserName: 'chromium',
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    launchOptions: {
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
    // Keep action and DOM diagnostics locally without retaining a filmstrip for every map interaction.
    trace: fullTrace
      ? 'retain-on-failure'
      : { mode: 'retain-on-failure', snapshots: true, screenshots: false, sources: false },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: publicSite
      ? `node scripts/serve-site.mjs ${port}`
      : `${build}exec node scripts/serve-e2e.mjs ${port}`,
    // Only the server that bound our port can announce readiness.
    wait: { stdout: publicSite ? /Serving data\/site at / : /Serving E2E at / },
    timeout: 120_000,
    reuseExistingServer: false,
  },
});
