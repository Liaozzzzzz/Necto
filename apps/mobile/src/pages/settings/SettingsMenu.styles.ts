import { C, createThemedStyleSheet } from '@/constants/theme';
import { layout } from '@/constants/design';

const styles = createThemedStyleSheet(() => ({
  group: { marginBottom: layout.cardGap },
  groupLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    color: C.muted,
    marginLeft: 4,
    marginBottom: layout.inlineGap,
  },
  glyph: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusDot: { width: 5, height: 5, borderRadius: 3 },
}));
export default styles;
