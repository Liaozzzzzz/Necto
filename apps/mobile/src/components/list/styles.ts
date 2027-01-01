import { layout, radius, typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  list: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: radius.card,
    backgroundColor: C.card,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: layout.rowGap,
    paddingHorizontal: layout.cardPadding,
    paddingVertical: 12,
  },
  itemDivider: { borderBottomWidth: 1, borderBottomColor: C.divider },
  itemDisabled: { opacity: 0.45 },
  itemPressed: { backgroundColor: C.paperQuiet },
  prefix: { alignSelf: 'center' },
  body: { flex: 1, minWidth: 0 },
  title: { ...typeScale.strong, fontWeight: '700', color: C.ink },
  description: { ...typeScale.meta, color: C.muted, marginTop: 2 },
  extra: { alignSelf: 'center' },
  suffix: { alignSelf: 'center' },
}));

export default styles;
