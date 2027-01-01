/**
 * Shared metrics for the mobile UI. Screens should compose these primitives
 * instead of inventing another border radius, control height or text scale.
 */
export const radius = {
  xs: 4,
  sm: 10,
  md: 12,
  lg: 16,
  xl: 20,
  card: 24,
  pill: 999,
} as const;

export const controlHeight = {
  mini: 28,
  small: 32,
  medium: 44,
  large: 50,
} as const;

export const layout = {
  screenGutter: 20,
  screenTop: 15,
  screenBottom: 28,
  cardPadding: 18,
  cardGap: 16,
  rowGap: 10,
  inlineGap: 8,
} as const;

export const typeScale = {
  // Mirrors the shared typography ladder in packages/web-shared/src/tokens.css
  // (--n-font-size-* / --n-line-height-*). 12px is the hard floor on every end.
  caption: { fontSize: 12, lineHeight: 18 },
  footnote: { fontSize: 12, lineHeight: 18 },
  meta: { fontSize: 12, lineHeight: 18 },
  small: { fontSize: 12, lineHeight: 18 },
  body: { fontSize: 14, lineHeight: 22 },
  label: { fontSize: 14, lineHeight: 22 },
  strong: { fontSize: 14, lineHeight: 22 },
  subtitle: { fontSize: 16, lineHeight: 24 },
  section: { fontSize: 24, lineHeight: 32 },
  page: { fontSize: 30, lineHeight: 38 },
} as const;
