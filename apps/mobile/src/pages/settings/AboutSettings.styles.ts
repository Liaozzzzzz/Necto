import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  aboutFooter: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    paddingTop: 12,
    marginTop: 4,
  },
  aboutBrand: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 2.2,
    color: C.ink,
  },
  aboutTagline: { fontSize: 12, color: C.faint, marginTop: 2 },
}));
export default styles;
