import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  group: { marginBottom: 14 },
  groupLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    color: C.muted,
    marginLeft: 4,
    marginBottom: 7,
  },
  spoolStats: {
    gap: 8,
    padding: 12,
    marginTop: 8,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
  },
  spoolStat: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  spoolStatLabel: { flexShrink: 1, fontSize: 12, color: C.muted },
  spoolStatValue: { flexShrink: 1, fontSize: 12, fontWeight: '600', color: C.ink, textAlign: 'right' },
  spoolOverLimit: { fontSize: 12, color: C.danger, marginBottom: 8 },
}));

export default styles;
