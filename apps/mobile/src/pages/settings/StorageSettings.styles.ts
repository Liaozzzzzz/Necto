import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  cardBody: { padding: 0 },
  inlineList: { borderWidth: 0, borderRadius: 0, backgroundColor: 'transparent' },
  spoolStatValue: { fontSize: 14, lineHeight: 22, fontWeight: '600', color: C.ink, textAlign: 'right' },
  spoolOverLimit: { fontSize: 12, color: C.danger, marginHorizontal: 18, marginTop: 8 },
  spoolAction: { alignItems: 'flex-start', paddingHorizontal: 18, paddingVertical: 12 },
}));

export default styles;
