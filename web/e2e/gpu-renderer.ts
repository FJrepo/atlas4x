import { chromium, type FullConfig } from '@playwright/test';

async function rendererFor(config: FullConfig, projectName: string) {
  const project = config.projects.find(({ name }) => name === projectName)!;
  const browser = await chromium.launch(project.use.launchOptions);
  try {
    const page = await browser.newPage();
    return await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      return debug ? String(gl!.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : 'unavailable';
    });
  } finally {
    await browser.close();
  }
}

export default async function checkGpuRenderer(config: FullConfig) {
  const hardware = await rendererFor(config, 'vulkan');
  if (!/ANGLE.*NVIDIA.*Vulkan/i.test(hardware) || /SwiftShader/i.test(hardware)) {
    throw new Error(`Expected NVIDIA Vulkan WebGL in the device sandbox, got ${hardware}`);
  }
  console.log(`GPU WebGL renderer: ${hardware}`);

  const software = await rendererFor(config, 'swiftshader');
  if (!/SwiftShader/i.test(software)) {
    throw new Error(`Expected SwiftShader for pixel tests, got ${software}`);
  }
  console.log(`Pixel-test WebGL renderer: ${software}`);
}
