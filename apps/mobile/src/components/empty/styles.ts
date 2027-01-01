import { typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  emptyState: {
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  emptyIllustration: {
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  emptyTitle: {
    ...typeScale.subtitle,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
  },
  emptyDescription: {
    ...typeScale.footnote,
    color: C.muted,
    textAlign: 'center',
    marginTop: 4,
  },
  emptyAction: { marginTop: 12 },
}));

export default styles;
