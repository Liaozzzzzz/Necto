import { layout, radius, typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

export const CONTENT_PADDING = layout.cardPadding;

const styles = createThemedStyleSheet(() => ({
  card: {
    backgroundColor: C.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: C.line,
    padding: CONTENT_PADDING,
    marginBottom: layout.cardGap,
    shadowColor: C.shadow,
    shadowOpacity: 0.06,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 2,
  },
  borderless: { borderWidth: 0 },
  structuredCard: { padding: 0, overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: CONTENT_PADDING,
    paddingTop: 16,
    paddingBottom: 12,
  },
  headerMain: { flex: 1, minWidth: 0 },
  headerDivider: { borderBottomWidth: 1, borderBottomColor: C.divider },
  eyebrow: {
    ...typeScale.footnote,
    marginBottom: 4,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: C.muted,
  },
  title: {
    ...typeScale.section,
    fontWeight: '700',
    color: C.ink,
  },
  titleSmall: { ...typeScale.subtitle, fontWeight: '700' },
  description: { ...typeScale.footnote, color: C.muted, marginTop: 2 },
  descriptionSmall: { ...typeScale.caption, color: C.muted, marginTop: 2 },
  extra: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
  body: { paddingHorizontal: CONTENT_PADDING, paddingVertical: 16 },
  bodySmall: { paddingHorizontal: 14, paddingVertical: 12 },
  bodyCompact: { paddingVertical: 0 },
  footer: {
    paddingHorizontal: CONTENT_PADDING,
    paddingVertical: 12,
  },
  footerText: { ...typeScale.footnote, color: C.muted },
  actions: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  action: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 12,
  },
  actionDivider: { borderLeftWidth: 1, borderLeftColor: C.divider },
  divider: { marginHorizontal: CONTENT_PADDING },
}));

export default styles;
