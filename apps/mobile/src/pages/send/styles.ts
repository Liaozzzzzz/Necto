import { createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  flexButton: { flex: 1 },
  composer: { minHeight: 120, textAlignVertical: 'top' },
  composerActions: { flexDirection: 'row', gap: 10, marginTop: 10 },
}));
export default styles;
