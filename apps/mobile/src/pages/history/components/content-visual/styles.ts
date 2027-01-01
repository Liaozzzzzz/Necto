import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  frame: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    backgroundColor: C.paperQuiet,
    borderWidth: 1,
    borderColor: C.divider,
  },
  imageFrame: { backgroundColor: C.paperQuiet },
  image: { width: '100%', height: '100%' },
  colorFrame: {
    backgroundColor: C.card,
    padding: 3,
  },
  colorSwatch: {
    width: '100%',
    height: '100%',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: C.line,
  },
}));

export default styles;
