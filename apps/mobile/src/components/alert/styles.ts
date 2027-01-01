import { C, createThemedStyleSheet } from '@/constants/theme';
import { radius, typeScale } from '@/constants/design';

const styles = createThemedStyleSheet(() => ({
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: C.dangerSoft,
    borderRadius: radius.md,
    padding: 10,
    marginTop: 8,
  },
  errorMark: {
    color: C.danger,
    fontWeight: '800',
    fontSize: typeScale.body.fontSize,
    lineHeight: typeScale.body.lineHeight,
    marginRight: 7,
  },
  errorText: { flex: 1, color: C.danger, ...typeScale.body },
}));

export default styles;
