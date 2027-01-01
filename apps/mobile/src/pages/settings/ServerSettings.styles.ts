import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  flex: { flex: 1 },
  fullButton: { marginTop: 12 },
  reconnectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
  },
  reconnectValue: { fontSize: 14, lineHeight: 22, fontWeight: '600', color: C.ink },
  reconnectAction: { flex: 1 },
  pausedCard: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: C.accentLine,
    borderRadius: 12,
    backgroundColor: C.accentSoft,
    padding: 14,
  },
  pausedTitle: { fontSize: 12.5, fontWeight: '700', color: C.ink },
  pausedText: { fontSize: 12, lineHeight: 18, color: C.muted, marginTop: 4 },
  pausedButton: { alignSelf: 'flex-start', marginTop: 12 },
  inviteBox: { marginTop: 12, alignItems: 'center' },
  inviteQr: {
    width: 224,
    height: 224,
    borderRadius: 18,
    backgroundColor: '#fff',
    marginBottom: 12,
  },
  inviteMetaRow: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  inviteMeta: { fontSize: 12, fontWeight: '600', color: C.muted },
  inviteHint: { marginTop: 10, fontSize: 12, color: C.muted },
  pendingRow: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 10,
  },
  pendingText: { flex: 1, fontSize: 12, lineHeight: 18, color: C.muted },
  reviewLink: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '700',
    color: C.accent,
    textDecorationLine: 'underline',
  },
}));
export default styles;
