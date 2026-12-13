export const palettes = {
  Fjord: {
    mode: 'Light',
    column: '#FBFCFF',
    list: '#EDF2F8',
    ink: '#162638',
    muted: '#4A6073',
    highlight: '#1558AD',
    foreground: '#FFFFFF',
    pill: '#DCECFE',
    pillText: '#103B73',
    edge: '#63788D',
    off: '#DCE5EF',
    raised: '#FFFFFF',
    slip: '#DCE7F6',
    media: '#EFF4FB',
    fold: '#EBF1FA',
    composer: '#E7EFF8',
    code: '#E6EDF7',
    pressed: '#C8D9EE',
  },
  Linden: {
    mode: 'Light',
    column: '#FAFBF2',
    list: '#EDF0DF',
    ink: '#202B23',
    muted: '#526049',
    highlight: '#28603C',
    foreground: '#FFFFFF',
    pill: '#DEEAC6',
    pillText: '#244425',
    edge: '#6A795D',
    off: '#DFE4D0',
    raised: '#FFFFFF',
    slip: '#DEE6CD',
    media: '#F0F3E5',
    fold: '#EBEFDC',
    composer: '#E8EED8',
    code: '#E7EBD8',
    pressed: '#CDDAB8',
  },
  Iris: {
    mode: 'Dark',
    column: '#211F31',
    list: '#181726',
    ink: '#F1EEFB',
    muted: '#C0BCD3',
    highlight: '#C0AEFF',
    foreground: '#221935',
    pill: '#41375F',
    pillText: '#E9E0FF',
    edge: '#9389AC',
    off: '#38344B',
    raised: '#2A273D',
    slip: '#3F3856',
    media: '#2A273A',
    fold: '#2E2A40',
    composer: '#302B42',
    code: '#333044',
    pressed: '#51476B',
  },
  Ember: {
    mode: 'Dark',
    column: '#282320',
    list: '#1E1917',
    ink: '#F9F1E8',
    muted: '#CBC0B9',
    highlight: '#FFB780',
    foreground: '#362012',
    pill: '#503629',
    pillText: '#FFDABD',
    edge: '#A79384',
    off: '#433A33',
    raised: '#332C28',
    slip: '#49382F',
    media: '#302A25',
    fold: '#352E28',
    composer: '#392F29',
    code: '#39302B',
    pressed: '#604433',
  },
} as const;
export type Theme = keyof typeof palettes;
export type Palette = (typeof palettes)[Theme];

export interface Preference {
  theme: Theme;
  highlights: Partial<Record<Theme, string>>;
}
export const storageKey = 'odin.theme';

// Also embedded before first paint and in the self-contained Retry page.
// Keep all runtime dependencies inside this function or pass them as arguments.
export function themeRuntime(colors: typeof palettes, key: string) {
  function isTheme(name: unknown): name is Theme {
    return typeof name === 'string' && Object.hasOwn(colors, name);
  }
  const themeNames = Object.keys(colors).filter(isTheme);

  function highlightCheck(p: Palette, color: string) {
    if (!/^#[\da-f]{6}$/i.test(color)) {
      return undefined;
    }
    const text = Math.min(
      ...[p.foreground, p.column, p.list, p.slip].map((bg) => contrastRatio(color, bg)),
    );
    const fill = contrastRatio(color, p.composer);
    return { ratio: Math.min(text, fill), valid: text >= 4.5 && fill >= 3 };
  }

  function contrastRatio(first: string, second: string): number {
    const [lighter, darker] = [luminance(first), luminance(second)].toSorted((a, b) => b - a);
    return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
  }

  // The inline bootstrap cannot close over module-level functions.
  // oxlint-disable-next-line unicorn/consistent-function-scoping
  function luminance(hex: string): number {
    const digits = hex.slice(1);
    const full = digits.length === 3 ? digits.replaceAll(/./g, '$&$&') : digits;
    const [red, green, blue] = [0, 2, 4].map((offset) => {
      const channel = Number.parseInt(full.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
  }

  function read(): Preference | undefined {
    try {
      const data: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (!data || typeof data !== 'object' || !('theme' in data) || !isTheme(data.theme)) {
        return undefined;
      }
      const highlights: Preference['highlights'] = {};
      if ('highlights' in data && data.highlights && typeof data.highlights === 'object') {
        for (const [name, value] of Object.entries(data.highlights)) {
          if (
            isTheme(name) &&
            typeof value === 'string' &&
            highlightCheck(colors[name], value)?.valid
          ) {
            highlights[name] = value.toUpperCase();
          }
        }
      }
      return { theme: data.theme, highlights };
    } catch {
      return undefined;
    }
  }
  function apply(preference: Preference = { theme: 'Fjord', highlights: {} }) {
    const { theme, highlights } = preference;
    const root = document.documentElement;
    root.dataset.theme = theme;
    const override = highlights[theme];
    if (override) {
      root.style.setProperty('--highlight', override);
    } else {
      root.style.removeProperty('--highlight');
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.content = colors[theme].list;
    }
  }
  return { read, apply, highlightCheck, contrastRatio, themeNames };
}
export const {
  themeNames,
  read: readPreference,
  apply: applyTheme,
  highlightCheck,
  contrastRatio,
} = themeRuntime(palettes, storageKey);
