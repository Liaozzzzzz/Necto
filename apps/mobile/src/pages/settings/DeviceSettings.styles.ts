import { typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  input: { marginTop: 6 },
  error: {
    ...typeScale.footnote,
    color: C.danger,
    marginTop: 6,
  },
}));

export default styles;
