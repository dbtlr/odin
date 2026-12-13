import { expect, test } from 'vite-plus/test';
import { palettes, highlightCheck, contrastRatio } from '../src/theme/palette.ts';
test('contrast is the WCAG ratio, the same in either order', () => {
  expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
  expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
  expect(contrastRatio('#777', '#777777')).toBeCloseTo(1, 5);
});

test('a custom highlight must work on its own theme, including the foreground and text actions', () => {
  expect(highlightCheck(palettes.Linden, '#28603C')?.valid).toBe(true);
  expect(highlightCheck(palettes.Iris, '#28603C')?.valid).toBe(false);
  expect(highlightCheck(palettes.Iris, '#90E0CC')?.valid).toBe(true);
  expect(highlightCheck(palettes.Fjord, '#fff')).toBeUndefined();
  expect(highlightCheck(palettes.Fjord, '#FFFFFF')?.valid).toBe(false);
});
test.each(Object.entries(palettes))('%s keeps text, focus and control edges readable', (_, p) => {
  for (const bg of [p.column, p.list, p.slip, p.media, p.fold, p.composer, p.raised]) {
    for (const color of [p.ink, p.muted]) {
      expect(contrastRatio(bg, color)).toBeGreaterThanOrEqual(4.5);
    }
    for (const color of [p.edge, p.highlight]) {
      expect(contrastRatio(bg, color)).toBeGreaterThanOrEqual(3);
    }
  }
  expect(highlightCheck(p, p.highlight)?.valid).toBe(true);
  for (const [fg, bg] of [
    [p.ink, p.code],
    [p.ink, p.pressed],
    [p.muted, p.off],
    [p.pillText, p.pill],
  ] as const) {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  }
});

test('the first paint restores just the active theme and refuses unreadable stored highlights', async () => {
  const { runInNewContext } = await import('node:vm');
  const { startTheme } = await import('../src/theme/start.ts');
  function boot(highlight: string) {
    const root = {
      dataset: {},
      style: {
        removeProperty: () => {},
        setProperty: (key: string, value: string) => Object.assign(root.style, { [key]: value }),
      },
    };
    const localStorage = {
      getItem: () =>
        JSON.stringify({ theme: 'Iris', highlights: { Iris: highlight, Fjord: '#123456' } }),
    };
    runInNewContext(startTheme, {
      localStorage,
      document: { documentElement: root, querySelector: () => null },
    });
    return root;
  }
  expect(boot('#90E0CC')).toMatchObject({
    dataset: { theme: 'Iris' },
    style: { '--highlight': '#90E0CC' },
  });
  expect(boot('#111111').style).not.toHaveProperty('--highlight');
});
