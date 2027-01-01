import { radius } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.5 },
  box: {
    width: 16,
    height: 16,
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: C.lineStrong,
    backgroundColor: C.paperRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxChecked: { borderColor: C.accent, backgroundColor: C.accent },
}));

export default styles;
