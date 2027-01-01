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
  glyph: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.paperQuiet,
  },
  statusDot: { width: 5, height: 5, borderRadius: 3 },
}));
export default styles;
