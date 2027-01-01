import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  previewBox: {
    marginTop: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperInput,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  previewKind: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: C.accent,
    marginBottom: 4,
  },
  preview: { fontSize: 13, lineHeight: 19, color: C.ink },
  note: {
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    marginTop: 8,
  },
  errorBox: { marginTop: 10 },
  action: { flex: 1 },
}));
export default styles;
