import { createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  dot: { width: 7, height: 7, borderRadius: 4 },
}));

export default styles;
