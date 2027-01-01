import { createThemedStyleSheet } from '@/constants/theme';

/** Width of one revealed action; each caller sizes its tray from this. */
export const SWIPE_ACTION_WIDTH = 58;

const styles = createThemedStyleSheet(() => ({
  actionTray: {
    height: '100%',
    flexDirection: 'row',
    // Transparent so the empty (pre-mount) tray never flashes a card-colored
    // block; the buttons themselves supply the color once they fade in.
    backgroundColor: 'transparent',
  },
  actionTrayContent: {
    height: '100%',
    flexDirection: 'row',
  },
  swipeAction: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'column',
    gap: 4,
    paddingHorizontal: 2,
  },
  swipeActionText: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '700',
    textAlign: 'center',
    includeFontPadding: false,
  },
  disabled: { opacity: 0.45 },
  actionPressed: { opacity: 0.7 },
}));

export default styles;
