import { radius, typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';
import { focusRing } from '@/styles/effects';

const styles = createThemedStyleSheet(() => ({
  field: {
    flexDirection: 'row',
    alignItems: 'stretch',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: C.lineStrong,
    borderRadius: radius.lg,
    backgroundColor: C.paperRaised,
  },
  fieldFocused: {
    ...focusRing(),
  },
  fieldInvalid: { borderColor: C.danger },
  disabled: { opacity: 0.45 },
  step: { width: 38, alignItems: 'center', justifyContent: 'center' },
  stepPressed: { backgroundColor: C.paperQuiet },
  stepIconDisabled: { opacity: 0.3 },
  input: {
    flex: 1,
    minWidth: 42,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: C.divider,
    paddingHorizontal: 0,
    paddingVertical: 9,
    textAlign: 'center',
    ...typeScale.strong,
    fontWeight: '600',
    color: C.ink,
    includeFontPadding: false,
  },
}));

export default styles;
