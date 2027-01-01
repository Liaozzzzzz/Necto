import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  hitArea: { alignSelf: 'center', alignItems: 'center' },
  pressed: { opacity: 0.75 },
  track: {
    width: 44,
    height: 26,
    borderRadius: 13,
    padding: 3,
    justifyContent: 'center',
    backgroundColor: C.lineStrong,
  },
  trackOn: { backgroundColor: C.accent },
  disabled: { opacity: 0.45 },
  thumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: C.card,
    shadowColor: C.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 2,
  },
  thumbOn: { transform: [{ translateX: 18 }] },
}));

export default styles;
