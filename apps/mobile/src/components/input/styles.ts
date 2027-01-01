import { controlHeight, radius, typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';
import { focusRing } from '@/styles/effects';

const styles = createThemedStyleSheet(() => ({
  input: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: radius.lg,
    backgroundColor: C.paperRaised,
    color: C.ink,
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: controlHeight.medium,
    ...typeScale.strong,
  },
  focused: {
    ...focusRing(),
  },
  disabled: { opacity: 0.5 },
}));

export default styles;
