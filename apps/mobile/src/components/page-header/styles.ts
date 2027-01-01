import { C, createThemedStyleSheet } from '@/constants/theme';
import { typeScale } from '@/constants/design';

const styles = createThemedStyleSheet(() => ({
  pageHeading: { marginBottom: 16 },
  pageHeadingCollapsed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pageHeadingTopline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 4,
  },
  pageHeadingLead: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pageEyebrow: { marginBottom: 0 },
  pageHeadingAction: { alignSelf: 'flex-start' },
  pageTitle: {
    ...typeScale.page,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.5,
  },
  pageTitleCollapsed: {
    flex: 1,
    ...typeScale.page,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.5,
  },
  pageDescription: { ...typeScale.body, color: C.muted, marginTop: 6 },
}));

export default styles;
