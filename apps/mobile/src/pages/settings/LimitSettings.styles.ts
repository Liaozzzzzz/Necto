import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  cardBody: { padding: 0 },
  inlineList: { borderWidth: 0, borderRadius: 0, backgroundColor: 'transparent' },
  pickerValue: { fontSize: 14, lineHeight: 22, fontWeight: '600', color: C.ink },
}));

export default styles;
