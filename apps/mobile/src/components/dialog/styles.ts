import { layout, radius, typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(31,35,44,0.42)',
    justifyContent: 'center',
    padding: 22,
  },
  card: {
    backgroundColor: C.card,
    borderRadius: radius.card,
    padding: 20,
  },
  title: {
    fontSize: 20,
    lineHeight: 27,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  body: { ...typeScale.body, color: C.muted, marginBottom: 8 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: layout.rowGap,
    marginTop: 16,
  },
}));

export default styles;
