import { layout, radius } from '@/constants/design';
import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  card: {
    backgroundColor: C.card,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: C.line,
    padding: layout.cardPadding,
    marginBottom: layout.cardGap,
    shadowColor: C.shadow,
    shadowOpacity: 0.06,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 2,
  },
}));

export default styles;
