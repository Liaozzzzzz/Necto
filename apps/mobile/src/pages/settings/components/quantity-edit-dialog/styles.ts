import { typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  fields: { marginTop: 4 },
  field: {},
  fieldSpacing: { marginTop: 12 },
  label: {
    ...typeScale.small,
    fontWeight: '600',
    color: C.ink,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 5,
  },
  inputRowNoLabel: { marginTop: 0 },
  input: { flex: 1 },
  unit: { ...typeScale.small, color: C.muted },
  error: {
    ...typeScale.footnote,
    color: C.danger,
    marginTop: 4,
  },
  note: { ...typeScale.footnote, color: C.faint, marginTop: 10 },
}));

export default styles;
