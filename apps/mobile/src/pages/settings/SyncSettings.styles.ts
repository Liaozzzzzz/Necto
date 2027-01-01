import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  flex: { flex: 1 },
  hideOfflineRow: { marginTop: 4 },
  hideOfflineText: { fontSize: 13, color: C.ink },
  fullButton: { marginTop: 12 },
  bindInput: { marginTop: 8 },
  lanSectionLabel: { marginTop: 16 },
  lanNetworkRow: {
    alignItems: 'flex-start',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.divider,
    padding: 11,
    marginTop: 8,
  },
  lanNetworkRowSelected: { borderColor: C.accent, backgroundColor: C.accentSoft },
  lanNetworkName: { fontSize: 12, fontWeight: '700', color: C.ink },
  lanNetworkAddresses: {
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    marginTop: 2,
  },
}));
export default styles;
