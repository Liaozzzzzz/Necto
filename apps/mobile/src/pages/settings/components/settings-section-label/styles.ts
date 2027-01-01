import { typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  row: { paddingHorizontal: 4, marginBottom: 8 },
  label: {
    ...typeScale.footnote,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: C.muted,
  },
}));

export default styles;
