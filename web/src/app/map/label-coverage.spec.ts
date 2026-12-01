import { RADIUS, ROW_SPACING } from '../core/grid/grid';
import { coveredLabel } from './label-coverage';

it('rejects even a narrow fog tip inside a plate while permitting the domestic side', () => {
  const tiles = {
    byKey: new Map([
      ['0_0', 0],
      ['0_1', 1],
      ['-1_1', 2],
    ]),
  };
  const fog = [false, true, false];
  const y = ROW_SPACING - RADIUS + 8;
  expect(coveredLabel([2350, y, 2440, y + 2], tiles, fog)).toBe(true);
  expect(coveredLabel([2350, y, 2530, y + 2], tiles, fog)).toBe(false);
  expect(coveredLabel([9000, 0, 9400, 300], tiles, fog)).toBe(false);
});
