import { layout, radius, typeScale } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

export const ui = createThemedStyleSheet(() => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: layout.rowGap },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: layout.rowGap,
  },
  eyebrow: {
    ...typeScale.footnote,
    fontWeight: '700',
    letterSpacing: 1.4,
    color: C.muted,
    marginBottom: 4,
  },
  sectionTitle: {
    ...typeScale.section,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  body: { ...typeScale.body, color: C.muted, marginBottom: 8 },
  footnote: { ...typeScale.footnote, color: C.faint, marginTop: 8 },
  input: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: radius.lg,
    backgroundColor: C.paperInput,
    color: C.ink,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
}));
