import { expect, type Page } from '@playwright/test';
import type { Lens } from '../src/app/core/release/release';

export const legendDisclosure = (page: Page) => page.locator('.dock-legend, button.legend-heading');

export async function openLegendSigns(page: Page) {
  const disclosure = legendDisclosure(page);
  if ((await disclosure.getAttribute('aria-expanded')) === 'false') await disclosure.click();
  const trigger = page.locator('.legend-signs-trigger');
  if (await trigger.count()) {
    const sheet = page.locator('#legend-signs');
    if (!(await sheet.evaluate((el) => el.matches(':popover-open')))) await trigger.click();
    await expect(sheet).toBeVisible();
    return sheet;
  }
  return page.locator('.map-meta .legend-sheet');
}

export async function openLayers(page: Page) {
  const layers = page.locator('#mobile-layers');
  if (!(await layers.isVisible())) await page.locator('.layers-trigger').click();
  await expect(layers).toBeVisible();
  return layers;
}

export async function chooseLens(page: Page, name: string) {
  await page.locator('.lens-menu-trigger').click();
  const button = page.locator('#lens-menu').getByRole('button', { name, exact: true });
  await button.click();
  await expect(page.locator('#lens-menu button[aria-pressed=true]')).toHaveText(name);
}

export async function checkAllLegends(page: Page, lenses: readonly Lens[]) {
  const layouts = [
    { viewport: { width: 1280, height: 900 }, disclosure: '.dock-legend' },
    { viewport: { width: 375, height: 900 }, disclosure: 'button.legend-heading' },
  ];
  const languages = [
    { code: 'en', button: 'English', legendName: 'Map legend' },
    { code: 'de', button: 'Deutsch', legendName: 'Kartenlegende' },
  ] as const;
  for (const { code, button, legendName } of languages) {
    await page.getByRole('button', { name: button }).click();
    const legend = page.getByRole('region', { name: legendName });
    for (const lens of lenses) {
      await chooseLens(page, lens.label[code]);
      await expect.poll(() => page.evaluate(() => window.__atlas?.lens)).toBe(lens.id);
      for (const { viewport, disclosure } of layouts) {
        await page.setViewportSize(viewport);
        const heading = page.locator(disclosure);
        await expect(heading).toBeVisible();
        if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click();
        const swatches = legend.locator('.swatches');
        await expect(swatches).toBeVisible();
        await expect(swatches.getByRole('listitem').first()).toBeAttached();
        const labels = legend.locator('.swatch-label:not(.visually-hidden), .ramp-marks span');
        const problems = await labels.evaluateAll((nodes) => {
          if (!nodes.length) return [];
          const bounds = nodes[0].closest('.swatches, .legend-ramp')!.getBoundingClientRect();
          const range = document.createRange();
          const fragments = nodes.map((node) => {
            range.selectNodeContents(node);
            return [...range.getClientRects()];
          });
          const problems: string[] = [];
          for (const [index, rects] of fragments.entries()) {
            for (const rect of rects) {
              if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1) {
                problems.push(`Outside legend: ${nodes[index].textContent}`);
              }
              for (let other = index + 1; other < fragments.length; other++) {
                if (
                  fragments[other].some(
                    (box) =>
                      rect.left < box.right &&
                      rect.right > box.left &&
                      rect.top < box.bottom &&
                      rect.bottom > box.top,
                  )
                ) {
                  problems.push(`${nodes[index].textContent} overlaps ${nodes[other].textContent}`);
                }
              }
            }
          }
          return problems;
        });
        expect(problems, `${lens.id}, ${code}, ${viewport.width}px`).toEqual([]);
      }
      await page.setViewportSize(layouts[0].viewport);
    }
  }
}
