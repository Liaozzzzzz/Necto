import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  inviter: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 4,
  },
  codeBox: {
    marginTop: 10,
    borderRadius: 16,
    backgroundColor: C.paperInput,
    borderWidth: 1,
    borderColor: C.line,
    paddingVertical: 18,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  codeLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: C.faint,
  },
  code: {
    fontSize: 40,
    lineHeight: 48,
    fontWeight: '800',
    letterSpacing: 8,
    textAlign: 'center',
    color: C.ink,
    marginVertical: 6,
  },
  hint: {
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    textAlign: 'center',
  },
  action: { flex: 1 },
}));
export default styles;
