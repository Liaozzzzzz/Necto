import { C, createThemedStyleSheet } from '@/constants/theme';
import { layout, radius } from '@/constants/design';

const styles = createThemedStyleSheet(() => ({
  headActions: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  taskEntryPanel: { padding: 0, overflow: 'hidden' },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchWrap: { flex: 1, position: 'relative' },
  search: { paddingVertical: 9, paddingRight: 32 },
  searchClear: {
    position: 'absolute',
    right: 4,
    top: 0,
    bottom: 0,
    width: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  categoryHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    marginBottom: 7,
  },
  categoryLabel: { fontSize: 12, fontWeight: '700', color: C.muted },
  categoryMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  resultCount: { fontSize: 12, color: C.faint },
  pinnedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  pinnedToggleActive: { backgroundColor: C.goldSoft, borderColor: C.gold },
  pinnedToggleText: { fontSize: 12, fontWeight: '600', color: C.muted },
  pinnedToggleTextActive: { color: C.gold },
  filterScroll: { flexGrow: 0 },
  filterRow: { flexDirection: 'row', gap: 7, paddingRight: 18 },
  filter: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  filterActive: { backgroundColor: C.accentSoft, borderColor: C.accent },
  filterText: { fontSize: 12, fontWeight: '600', color: C.muted },
  filterTextActive: { color: C.accent },
  listPanel: { padding: 0, marginTop: 12, overflow: 'hidden' },
  // FlatList rows cannot share one Card wrapper, so each row carries its
  // column borders and the first/last row finish the rounded card surface.
  // The height is fixed so PageList can publish a getItemLayout: FlatList then
  // knows the full content height while only mounting the visible window.
  listRow: {
    height: 70,
    backgroundColor: C.card,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: C.line,
    borderBottomColor: C.divider,
    overflow: 'hidden',
  },
  listRowFirst: {
    borderTopWidth: 1,
    borderTopColor: C.line,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  listRowLast: {
    borderBottomColor: C.line,
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
  },
  listTopGap: { height: 12 },
  listBottomGap: { height: layout.cardGap },
  clearRow: { flexDirection: 'row', marginTop: 12 },
  footnote: {
    fontSize: 12,
    lineHeight: 18,
    color: C.faint,
    paddingHorizontal: 4,
    marginTop: 2,
  },
}));
export default styles;
