import { StyleSheet, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native';

/**
 * Necto mobile palettes — "First Light" (晨光), matching the desktop tokens.
 * The theme ids mirror the desktop CSS tokens so a choice reads the same on
 * both clients: pine = First Light (default, terracotta), blue = Clear sky,
 * teal = Mint, violet = Wisteria, cocoa = Cocoa, yuzu = Yuzu.
 */
export type ThemeName = 'pine' | 'blue' | 'teal' | 'violet' | 'cocoa' | 'yuzu';

export interface Palette {
  bg: string;
  card: string;
  ink: string;
  muted: string;
  faint: string;
  line: string;
  lineStrong: string;
  accent: string;
  accentSoft: string;
  accentStrong: string;
  accentMuted: string;
  accentLine: string;
  vermilion: string;
  vermilionSoft: string;
  gold: string;
  goldSoft: string;
  danger: string;
  dangerSoft: string;
  white: string;
  paperQuiet: string;
  paperInput: string;
  paperRaised: string;
  divider: string;
  success: string;
  /** Dark success text, aligned with the desktop `--n-moss` token. */
  moss: string;
  mossSoft: string;
  shadow: string;
  /** Sky-blue pastel tile + ink (First Light bento). */
  info: string;
  infoSoft: string;
}

/** 晨光 First Light (default): cream paper, white cards, terracotta accent. */
const pine: Palette = {
  bg: '#f7f4ee',
  card: '#ffffff',
  ink: '#1f232c',
  muted: '#596171',
  faint: '#646c7c',
  line: '#e9e3d8',
  lineStrong: '#d6cec0',
  accent: '#b84a2c',
  accentSoft: '#f9e8df',
  accentStrong: '#89321a',
  accentMuted: '#dcb7a8',
  accentLine: '#edcdbf',
  vermilion: '#b84a2c',
  vermilionSoft: '#f9e8df',
  gold: '#946200',
  goldSoft: '#fff2d2',
  danger: '#b23a2e',
  dangerSoft: '#fbe8e3',
  white: '#ffffff',
  paperQuiet: '#f0ebe2',
  paperInput: '#ffffff',
  paperRaised: '#ffffff',
  divider: '#f0ece3',
  success: '#9ad8b8',
  moss: '#287a57',
  mossSoft: '#e0f4e8',
  shadow: '#1f232c',
  info: '#2c6b9c',
  infoSoft: '#e7f2fb',
};

/** 晴空 Clear sky: cool blue-white paper with a soft slate-blue accent. */
const blue: Palette = {
  bg: '#f2f6fb',
  card: '#ffffff',
  ink: '#172433',
  muted: '#566b82',
  faint: '#5a7087',
  line: '#dae4ef',
  lineStrong: '#c3d3e4',
  accent: '#3b72a4',
  accentSoft: '#e4edf7',
  accentStrong: '#28547f',
  accentMuted: '#9bbcd6',
  accentLine: '#c0d7e9',
  vermilion: '#3b72a4',
  vermilionSoft: '#e4edf7',
  gold: '#8d620e',
  goldSoft: '#fdf1d6',
  danger: '#a8342b',
  dangerSoft: '#fae8e4',
  white: '#ffffff',
  paperQuiet: '#e6eef7',
  paperInput: '#ffffff',
  paperRaised: '#ffffff',
  divider: '#ebf1f8',
  success: '#9ad4be',
  moss: '#2a7557',
  mossSoft: '#e0f2ea',
  shadow: '#172433',
  info: '#2a5f9b',
  infoSoft: '#e4eefb',
};

/** 薄荷 Mint: green-tinged paper with a deep teal accent. */
const teal: Palette = {
  bg: '#f2f7f3',
  card: '#ffffff',
  ink: '#152720',
  muted: '#526a60',
  faint: '#5e766c',
  line: '#dbe7df',
  lineStrong: '#bdd2c7',
  accent: '#0e8a80',
  accentSoft: '#dff3ef',
  accentStrong: '#0a655e',
  accentMuted: '#9bc9c3',
  accentLine: '#bfded9',
  vermilion: '#0e8a80',
  vermilionSoft: '#dff3ef',
  gold: '#8b6414',
  goldSoft: '#fbf0d4',
  danger: '#9f322a',
  dangerSoft: '#f9e7e2',
  white: '#ffffff',
  paperQuiet: '#e5efe8',
  paperInput: '#ffffff',
  paperRaised: '#ffffff',
  divider: '#e8f1ec',
  success: '#99d1bd',
  moss: '#2b7155',
  mossSoft: '#e0f1e6',
  shadow: '#12241d',
  info: '#286679',
  infoSoft: '#e2f0f3',
};

/** 紫藤 Wisteria: lilac paper with a soft violet accent. */
const violet: Palette = {
  bg: '#f6f3fb',
  card: '#ffffff',
  ink: '#221d2e',
  muted: '#655b7a',
  faint: '#6a607f',
  line: '#e5def0',
  lineStrong: '#d0c5e2',
  accent: '#6d55c0',
  accentSoft: '#eee9fb',
  accentStrong: '#54409c',
  accentMuted: '#b8a9e0',
  accentLine: '#d3c8eb',
  vermilion: '#6d55c0',
  vermilionSoft: '#eee9fb',
  gold: '#946200',
  goldSoft: '#fff2d2',
  danger: '#b23a2e',
  dangerSoft: '#fbe8e3',
  white: '#ffffff',
  paperQuiet: '#efeaf5',
  paperInput: '#ffffff',
  paperRaised: '#ffffff',
  divider: '#eee8f5',
  success: '#9ad8b8',
  moss: '#287a57',
  mossSoft: '#e0f4e8',
  shadow: '#221d2e',
  info: '#2c6b9c',
  infoSoft: '#e7f2fb',
};

/** 可可 Cocoa: latte paper with a warm caramel accent. */
const cocoa: Palette = {
  bg: '#f8f2e9',
  card: '#ffffff',
  ink: '#2a211b',
  muted: '#6b5c50',
  faint: '#75665a',
  line: '#e8dccb',
  lineStrong: '#d4c4ae',
  accent: '#855537',
  accentSoft: '#f3e6dc',
  accentStrong: '#683f26',
  accentMuted: '#c6a48f',
  accentLine: '#e2c9b8',
  vermilion: '#855537',
  vermilionSoft: '#f3e6dc',
  gold: '#8b6414',
  goldSoft: '#fbf0d4',
  danger: '#9f322a',
  dangerSoft: '#f8e3dd',
  white: '#ffffff',
  paperQuiet: '#efe6d8',
  paperInput: '#ffffff',
  paperRaised: '#ffffff',
  divider: '#efe5d8',
  success: '#9acfbb',
  moss: '#2b7155',
  mossSoft: '#e0f1e6',
  shadow: '#2a211b',
  info: '#286679',
  infoSoft: '#e2f0f3',
};

/** 柚子 Yuzu: citrus-cream paper with an olive-gold accent. */
const yuzu: Palette = {
  bg: '#f8f5e8',
  card: '#ffffff',
  ink: '#26261c',
  muted: '#676750',
  faint: '#706d58',
  line: '#e6e2cf',
  lineStrong: '#d2ceb5',
  accent: '#71651b',
  accentSoft: '#f1edd3',
  accentStrong: '#564b0f',
  accentMuted: '#c2b98d',
  accentLine: '#ddd5b4',
  vermilion: '#71651b',
  vermilionSoft: '#f1edd3',
  gold: '#7f5a0e',
  goldSoft: '#f6e9c9',
  danger: '#9f322a',
  dangerSoft: '#f8e3dd',
  white: '#ffffff',
  paperQuiet: '#efead8',
  paperInput: '#ffffff',
  paperRaised: '#ffffff',
  divider: '#efead7',
  success: '#9acfbb',
  moss: '#2b7155',
  mossSoft: '#e0f1e6',
  shadow: '#26261c',
  info: '#286679',
  infoSoft: '#e2f0f3',
};

export const PALETTES: Record<ThemeName, Palette> = {
  pine,
  blue,
  teal,
  violet,
  cocoa,
  yuzu,
};

export interface ThemeOption {
  id: ThemeName;
  /** Simplified Chinese source label, translated at render time with t(). */
  label: string;
  description: string;
}

export const THEME_OPTIONS: ReadonlyArray<ThemeOption> = [
  {
    id: 'pine',
    label: 'common:pine',
    description: 'constants:theme.warm-paper-texture-with-pine-accents-nectos-classic-look',
  },
  {
    id: 'blue',
    label: 'constants:theme.blue',
    description: 'constants:theme.calm-mist-blue-paper-with-a-navy-sidebar-suited-to-long-work-ses',
  },
  {
    id: 'teal',
    label: 'constants:theme.teal',
    description: 'constants:theme.crisp-teal-paper-with-a-deep-teal-primary-clear-information-with',
  },
  {
    id: 'violet',
    label: 'constants:theme.violet',
    description: 'constants:theme.lilac-paper-with-a-soft-violet-accent-calm-and-soft',
  },
  {
    id: 'cocoa',
    label: 'constants:theme.cocoa',
    description: 'constants:theme.latte-paper-with-a-warm-caramel-accent-cozy-and-readable',
  },
  {
    id: 'yuzu',
    label: 'constants:theme.yuzu',
    description: 'constants:theme.citrus-cream-paper-with-an-olive-gold-accent-fresh-and-distinct',
  },
];

let activeTheme: ThemeName = 'pine';
let themeRevision = 0;

export function isThemeName(value: unknown): value is ThemeName {
  return (
    value === 'pine' ||
    value === 'blue' ||
    value === 'teal' ||
    value === 'violet' ||
    value === 'cocoa' ||
    value === 'yuzu'
  );
}

export function getActiveTheme(): ThemeName {
  return activeTheme;
}

export function setActiveTheme(theme: ThemeName): void {
  if (theme === activeTheme) {
    return;
  }
  activeTheme = theme;
  themeRevision += 1;
}

export function getPalette(): Palette {
  return PALETTES[activeTheme];
}

/**
 * Live palette proxy. Components can keep reading `C.accent`; after a theme
 * switch the next render sees the new value.
 */
export const C: Palette = new Proxy({} as Palette, {
  get(_target, property) {
    return (PALETTES[activeTheme] as unknown as Record<PropertyKey, unknown>)[property];
  },
});

/**
 * Drop-in replacement for StyleSheet.create whose style object is rebuilt
 * lazily after a theme switch. All existing style modules can keep their
 * object literal shape (`C.accent`, etc.) without re-creating themselves on
 * every render.
 */
type NamedStyles<T> = { [P in keyof T]: ViewStyle | TextStyle | ImageStyle };

export function createThemedStyleSheet<T extends NamedStyles<T> | NamedStyles<any>>(
  factory: () => T & NamedStyles<any>,
): T {
  let cached: T | null = null;
  let cachedRevision = -1;

  const ensure = (): T => {
    if (!cached || cachedRevision !== themeRevision) {
      cached = StyleSheet.create(factory());
      cachedRevision = themeRevision;
    }
    return cached;
  };

  return new Proxy({} as T, {
    get(_target, property) {
      return Reflect.get(ensure() as object, property);
    },
    has(_target, property) {
      return Reflect.has(ensure() as object, property);
    },
    ownKeys() {
      return Reflect.ownKeys(ensure() as object);
    },
    getOwnPropertyDescriptor(_target, property) {
      return Reflect.getOwnPropertyDescriptor(ensure() as object, property);
    },
  });
}
