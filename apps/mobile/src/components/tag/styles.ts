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
  smallText: { fontSize: 12, lineHeight: 18 },
  mediumText: { fontSize: 12, lineHeight: 18 },
  large: {
    minHeight: 27,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  largeText: { fontSize: 12.5, lineHeight: 18 },
}));

export default styles;
