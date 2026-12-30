/**
 * Shared metrics for the mobile UI. Screens should compose these primitives
 * instead of inventing another border radius, control height or text scale.
 */
export const radius = {
  xs: 8,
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
  caption: {fontSize: 10, lineHeight: 14},
  footnote: {fontSize: 10.5, lineHeight: 15},
  meta: {fontSize: 11, lineHeight: 16},
  small: {fontSize: 11.5, lineHeight: 17},
  body: {fontSize: 13, lineHeight: 19},
  label: {fontSize: 13, lineHeight: 18},
  strong: {fontSize: 13.5, lineHeight: 20},
  subtitle: {fontSize: 15.5, lineHeight: 21},
  section: {fontSize: 20, lineHeight: 26},
  page: {fontSize: 30, lineHeight: 36},
} as const;
