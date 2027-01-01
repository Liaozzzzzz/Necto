import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  provider: { flex: 1 },
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 100,
    elevation: 20,
  },
  bubble: {
    position: 'absolute',
    borderRadius: 8,
    backgroundColor: C.ink,
    paddingHorizontal: 10,
    paddingVertical: 6,
    shadowColor: C.ink,
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 8,
  },
  title: {
    color: C.white,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '500',
  },
  arrow: {
    position: 'absolute',
    width: 8,
    height: 8,
    backgroundColor: C.ink,
    transform: [{ rotate: '45deg' }],
  },
  arrowBottom: { bottom: -4 },
  arrowTop: { top: -4 },
}));

export default styles;
