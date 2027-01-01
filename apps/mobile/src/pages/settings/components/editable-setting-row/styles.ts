import { typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  value: {
    ...typeScale.body,
    maxWidth: 132,
    textAlign: 'right',
    fontWeight: '600',
    color: C.ink,
  },
  flush: { paddingHorizontal: 0 },
}));

export default styles;
