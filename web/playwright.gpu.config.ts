import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const icd = process.env['ATLAS_E2E_NVIDIA_ICD'];
if (process.env['ATLAS_E2E_DEVICE_SANDBOX'] !== '1' || !icd) {
  throw new Error('Run make e2e-gpu to validate GPU isolation and start the host monitors');
}

const exactPixels = /@swiftshader\b/;

const hardware = {
  args: [
    '--enable-gpu',
    '--ozone-platform=headless',
    '--use-gl=angle',
    '--use-angle=vulkan',
    '--disable-software-rasterizer',
  ],
  ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
  env: {
    ...process.env,
    VK_DRIVER_FILES: icd,
  },
};

export default defineConfig({
  ...base,
  globalSetup: './e2e/gpu-renderer.ts',
  projects: [
    {
      name: 'vulkan',
      testIgnore: ['a11y.spec.ts', 'public-catalogue.spec.ts'],
      grepInvert: exactPixels,
      use: { launchOptions: hardware },
    },
    {
      name: 'vulkan-a11y',
      testMatch: 'a11y.spec.ts',
      grepInvert: exactPixels,
      use: { launchOptions: hardware },
    },
    { name: 'swiftshader', testIgnore: 'public-catalogue.spec.ts', grep: exactPixels },
  ],
});
