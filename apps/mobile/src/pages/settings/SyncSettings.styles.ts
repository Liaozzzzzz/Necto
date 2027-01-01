import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  flex: { flex: 1, minWidth: 0 },
  cardBody: { padding: 0 },
  inlineList: { borderWidth: 0, borderRadius: 0, backgroundColor: 'transparent' },
  pickerValue: { fontSize: 14, lineHeight: 22, fontWeight: '600', color: C.ink },
  pauseHint: { fontSize: 12, lineHeight: 18, color: C.muted, paddingHorizontal: 18, paddingBottom: 12 },
  networkSection: {},
  networkHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
    paddingHorizontal: 18,
    paddingTop: 12,
  },
  groupLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    color: C.muted,
  },
  networkPort: { fontSize: 12, color: C.muted, fontVariant: ['tabular-nums'] },
  emptyText: { fontSize: 12, lineHeight: 18, color: C.faint, paddingHorizontal: 18, paddingVertical: 8 },
  lanNetworkRow: { alignItems: 'flex-start', paddingHorizontal: 18, paddingVertical: 12 },
  lanNetworkRowDivider: { borderBottomWidth: 1, borderBottomColor: C.divider },
  lanNetworkName: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: C.ink },
  lanNetworkAddresses: {
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    marginTop: 2,
  },
  lanNetworkWaiting: { fontSize: 12, lineHeight: 18, color: C.faint, marginTop: 2 },
}));

export default styles;
