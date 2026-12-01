// Runs in the Playwright document only. Snapshot the submitted drawing buffer
// before WebGL discards it. Read pixels after the following presentation opportunity.
export function observeMapPixels() {
  let published;
  const ready = new MutationObserver(() => {
    if (document.querySelector('.compass-rose')) {
      published = performance.now();
      ready.disconnect();
    }
  });
  ready.observe(document, { childList: true, subtree: true });
  const nativeFrame = window.requestAnimationFrame.bind(window);
  const sampler = document.createElement('canvas');
  const ctx = sampler.getContext('2d', { willReadFrequently: true });
  const terrain = new Set([0x8a6a55, 0xc9a464, 0x3f9a4c, 0xe6dd8c, 0xa7d17c]);
  const labelInk = new Set([0xeef2f7, 0xf3ecd7, 0x182e26, 0xfbf7e8]);
  const names = new Set();
  const nativeText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (name, ...args) {
    if (
      /^(Wien|Graz|Linz|Salzburg|Innsbruck|Klagenfurt|Bregenz|Eisenstadt|St\. Pölten)$/.test(name)
    )
      names.add(name);
    return nativeText.call(this, name, ...args);
  };
  let drawn;
  const restore = [];
  for (const type of [WebGLRenderingContext, WebGL2RenderingContext]) {
    const original = type.prototype.drawElements;
    type.prototype.drawElements = function (...args) {
      drawn = this.canvas;
      return original.apply(this, args);
    };
    restore.push(() => {
      type.prototype.drawElements = original;
    });
  }

  let pending = Promise.resolve();
  window.requestAnimationFrame = (callback) =>
    nativeFrame((time) => {
      drawn = null;
      callback(time);
      if (!drawn || !names.size || published === undefined || window.firstMapPixels) return;
      const canvas = document.querySelector('.map-canvas canvas');
      if (!canvas?.width || drawn !== canvas) return;
      const submitted = performance.now();
      const snapshot = createImageBitmap(canvas);
      const snapshotMs = performance.now() - submitted;
      const presented = new Promise((resolve) => nativeFrame(() => resolve(performance.now())));
      const spriteNames = [...names];
      // Test candidates in submission order, even if a later bitmap resolves first.
      pending = pending.then(async () => {
        const [bitmap, ms] = await Promise.all([snapshot, presented]);
        try {
          if (window.firstMapPixels) return;
          sampler.width = Math.ceil(bitmap.width / 2);
          sampler.height = Math.ceil(bitmap.height / 2);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(bitmap, 0, 0, sampler.width, sampler.height);
          const { data } = ctx.getImageData(0, 0, sampler.width, sampler.height);
          let terrainPixels = 0,
            labelPixels = 0;
          for (let i = 0; i < data.length; i += 4) {
            const color = data[i] * 65536 + data[i + 1] * 256 + data[i + 2];
            if (terrain.has(color)) terrainPixels++;
            if (labelInk.has(color)) labelPixels++;
          }
          window.lastMapProbe = { terrainPixels, labelPixels };
          if (terrainPixels < 100 || labelPixels < 3) return;
          CanvasRenderingContext2D.prototype.fillText = nativeText;
          for (const reset of restore) reset();
          window.requestAnimationFrame = nativeFrame;
          window.firstMapPixels = {
            ms,
            published,
            submitted,
            snapshotMs,
            terrainPixels,
            labelPixels,
            names: spriteNames,
          };
        } finally {
          bitmap.close();
        }
      });
    });
}
