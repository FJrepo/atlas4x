import { describe, expect, it } from 'vitest';
import {
  clampPlotPoint,
  editRangeBound,
  formatRangeBound,
  orderedRange,
  outwardRangeBound,
  parseRangeBound,
  type RangeEdit,
} from './range-input';
import { brushedUnits, type ScatterPoint, type ScatterRange } from './scatter-data';

describe('scatter range input', () => {
  it('parses app-locale decimals and grouping, with percentages in data units', () => {
    expect(parseRangeBound('1.572', 'de', false)).toBe(1572);
    expect(parseRangeBound('1.572', 'en', false)).toBe(1.572);
    expect(parseRangeBound('1,572.9', 'en', false)).toBe(1572.9);
    expect(parseRangeBound('  -1.572,9 ', 'de', false)).toBe(-1572.9);
    expect(parseRangeBound(',5', 'de', false)).toBe(0.5);
    expect(parseRangeBound('7.7', 'en', true)).toBe(0.077);
    expect(parseRangeBound('7,7', 'de', true)).toBe(0.077);
    expect(parseRangeBound(' \t ', 'de', false)).toBeNull();
  });

  it('rejects malformed or mixed separators, non-numbers and overflow', () => {
    for (const text of ['15.72', '1.000.00', '1,000.5', '2 kg', '0x10', '1e2', 'Infinity']) {
      expect(parseRangeBound(text, 'de', false)).toBeNaN();
    }
    for (const text of ['1,5', '10,00', '1.000,5', '1..0', 'NaN', '9'.repeat(310)]) {
      expect(parseRangeBound(text, 'en', false)).toBeNaN();
    }
  });

  it('uses the column precision and rounds omitted bounds outwards', () => {
    expect(formatRangeBound(1572.34, 'de', false, 1, false)).toBe('1.572,3');
    expect(formatRangeBound(0.06234, 'en', true, 1, false)).toBe('6.2');
    expect(outwardRangeBound(62.34, 0, false, 1, false)).toBe(62.3);
    expect(outwardRangeBound(62.34, 1, false, 1, false)).toBe(62.4);
    expect(outwardRangeBound(-62.34, 0, false, 1, false)).toBe(-62.4);
    expect(outwardRangeBound(0.29, 0, true, 1, false)).toBe(0.29);
    expect(outwardRangeBound(0.29, 1, true, 1, false)).toBe(0.29);
    const logMin = outwardRangeBound(0.000034, 0, true, 1, true);
    expect(logMin).toBe(0.00003);
    expect(formatRangeBound(logMin, 'de', true, 1, true)).toBe('0,003');
  });

  it('edits a dragged range without rounding the untouched bounds', () => {
    const brush: ScatterRange = [
      [2143.1234, 1012.6789],
      [62.34, 31.16],
    ];
    const defaults: ScatterRange = [
      [500, 3000],
      [20, 200],
    ];
    const dragged = { brush, omitted: [false, false, false, false] };
    expect(orderedRange(brush)).toEqual([
      [1012.6789, 2143.1234],
      [31.16, 62.34],
    ]);
    expect(editRangeBound(dragged, defaults, 0, 0, 2500).brush).toEqual([
      [2143.1234, 2500],
      [31.16, 62.34],
    ]);
  });

  it('uses the plotted bounds for erased edges and clears after the last is erased', () => {
    const defaults: ScatterRange = [
      [500, 3000],
      [20, 200],
    ];
    let edit: RangeEdit = { brush: null, omitted: [true, true, true, true] };
    edit = editRangeBound(edit, defaults, 0, 0, 1500);
    expect(edit.brush).toEqual([
      [1500, 3000],
      [20, 200],
    ]);
    edit = editRangeBound(edit, defaults, 1, 1, 85);
    edit = editRangeBound(edit, defaults, 0, 0, null);
    expect(edit.brush).toEqual([
      [500, 3000],
      [20, 85],
    ]);
    expect(editRangeBound(edit, defaults, 1, 1, null).brush).toBeNull();
  });

  it('uses typed bounds inclusively against the exact data', () => {
    const points = [62.3, 62.34].map(
      (y, index) => ({ x: 1000, y, row: { id: String(index) } }) as ScatterPoint,
    );
    const range = editRangeBound(
      { brush: null, omitted: [true, true, true, true] },
      [
        [1000, 1000],
        [62.3, 62.4],
      ],
      1,
      1,
      parseRangeBound('62,3', 'de', false),
    );
    expect(brushedUnits(points, range.brush!)).toEqual(new Set(['0']));
  });

  it('clamps both corners to the plot without moving inside coordinates', () => {
    expect(clampPlotPoint([-5, 800], [48, 10], [710, 460])).toEqual([48, 460]);
    expect(clampPlotPoint([800, -5], [48, 10], [710, 460])).toEqual([710, 10]);
    expect(clampPlotPoint([300, 180], [48, 10], [710, 460])).toEqual([300, 180]);
  });
});
