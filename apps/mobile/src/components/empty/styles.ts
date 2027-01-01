import { typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  emptyState: {
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 30,
  },
  emptyGlyph: {
    width: 48,
    height: 48,
    borderRadius: 15,
    backgroundColor: C.bg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 13,
  },
  emptyTitle: {
    ...typeScale.section,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
  },
  emptyDescription: {
    ...typeScale.body,
    color: C.muted,
    textAlign: 'center',
    marginTop: 5,
  },
  emptyAction: { marginTop: 14 },
}));

export default styles;
