import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  horizontal: { height: 1, backgroundColor: C.divider },
  vertical: { width: 1, alignSelf: 'stretch', backgroundColor: C.divider },
  spacingHorizontal: { marginVertical: 24 },
  spacingVertical: { marginHorizontal: 8 },
  spacingSmall: { marginVertical: 12 },
}));

export default styles;
