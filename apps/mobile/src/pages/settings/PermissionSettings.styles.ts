import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  flex: { flex: 1, minWidth: 0 },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 7,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
  },
  headLabel: { fontSize: 12, fontWeight: '700', color: C.muted },
  headColumn: {
    width: 66,
    fontSize: 12,
    fontWeight: '700',
    color: C.muted,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
  },
  categoryName: { fontSize: 12.5, fontWeight: '700', color: C.ink },
  column: { width: 66, alignItems: 'stretch' },
}));

export default styles;
