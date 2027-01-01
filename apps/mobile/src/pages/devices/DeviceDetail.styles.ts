import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  backRow: { alignItems: 'flex-start', marginLeft: -8, marginBottom: 2 },
  flex: { flex: 1, minWidth: 0 },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 8,
    marginBottom: 2,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 14, fontWeight: '800' },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 14,
    marginTop: 10,
    marginBottom: 2,
  },
  stat: { width: '50%' },
  statLabel: { fontSize: 12, color: C.faint },
  statValue: { fontSize: 14, fontWeight: '700', color: C.ink, marginTop: 3 },
  statValueAccent: { color: C.accent },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    borderTopWidth: 1,
    borderTopColor: C.divider,
    marginTop: 8,
  },
  controlTitle: { fontSize: 12.5, fontWeight: '700', color: C.ink },
  controlDescription: { fontSize: 12, lineHeight: 18, color: C.muted, marginTop: 2 },
  matrix: {
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: C.divider,
  },
  matrixHead: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 7,
  },
  matrixHeadText: {
    width: 76,
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '700',
    color: C.faint,
  },
  matrixRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: C.divider,
  },
  matrixLabel: { flex: 1, minWidth: 0 },
  matrixLabelText: { fontSize: 12, fontWeight: '600', color: C.ink },
  matrixHint: { fontSize: 12, color: C.danger, marginTop: 2 },
  matrixToggle: {
    width: 72,
    marginLeft: 4,
  },
  removeButton: { marginTop: 12 },
}));

export default styles;
