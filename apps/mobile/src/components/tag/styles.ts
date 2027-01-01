import { createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderStyle: 'solid',
  },
  small: {
    minHeight: 18,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  medium: {
    minHeight: 24,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  text: {
    fontWeight: '600',
    includeFontPadding: false,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  smallText: { fontSize: 12, lineHeight: 18 },
  mediumText: { fontSize: 12, lineHeight: 18 },
  large: {
    minHeight: 27,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  largeText: { fontSize: 12.5, lineHeight: 18 },
  circleSmall: {
    width: 18,
    height: 18,
    minHeight: 18,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 9,
    justifyContent: 'center',
  },
  circleMedium: {
    width: 24,
    height: 24,
    minHeight: 24,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 12,
    justifyContent: 'center',
  },
  circleLarge: {
    width: 27,
    height: 27,
    minHeight: 27,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 13.5,
    justifyContent: 'center',
  },
}));

export default styles;
