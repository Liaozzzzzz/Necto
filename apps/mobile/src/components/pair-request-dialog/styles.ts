import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  deviceBox: {
    marginTop: 10,
    borderRadius: 16,
    backgroundColor: C.paperInput,
    borderWidth: 1,
    borderColor: C.line,
    paddingVertical: 16,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  deviceName: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  deviceId: {
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    textAlign: 'center',
    fontFamily: 'monospace',
  },
  action: { flex: 1 },
}));

export default styles;
