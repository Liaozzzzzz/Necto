import { controlHeight, radius, typeScale } from '@/constants/design';
import { createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  button: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  block: { alignSelf: 'stretch', width: '100%' },
  size_mini: {
    minHeight: controlHeight.mini,
    borderRadius: radius.pill,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  size_small: {
    minHeight: controlHeight.small,
    borderRadius: radius.pill,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  size_middle: {
    minHeight: controlHeight.medium,
    borderRadius: radius.pill,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  size_large: {
    minHeight: controlHeight.large,
    borderRadius: radius.pill,
    paddingVertical: 13,
    paddingHorizontal: 18,
  },
  shape_rounded: { borderRadius: radius.pill },
  shape_rectangular: { borderRadius: 0 },
  iconOnly_mini: {
    width: 28,
    height: 28,
    minHeight: 28,
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  iconOnly_small: {
    width: 32,
    height: 32,
    minHeight: 32,
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  iconOnly_middle: {
    width: 36,
    height: 36,
    minHeight: 36,
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  iconOnly_large: {
    width: 44,
    height: 44,
    minHeight: 44,
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
  borderless: { borderWidth: 0 },
  buttonText: {
    ...typeScale.body,
    fontWeight: '700',
    includeFontPadding: false,
    textAlign: 'center',
    textAlignVertical: 'center',
  },
  buttonText_mini: {
    fontSize: typeScale.meta.fontSize,
    lineHeight: typeScale.meta.lineHeight,
  },
  buttonText_small: {
    fontSize: typeScale.small.fontSize,
    lineHeight: typeScale.small.lineHeight,
  },
  buttonText_large: {
    fontSize: typeScale.strong.fontSize,
    lineHeight: typeScale.strong.lineHeight,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'stretch',
    gap: 4,
  },
}));

export default styles;
