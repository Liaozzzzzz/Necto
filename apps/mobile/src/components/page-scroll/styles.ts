import { C, createThemedStyleSheet } from '@/constants/theme';
import { layout } from '@/constants/design';

export const PAGE_HEADER_TOP_PADDING = 15;

const styles = createThemedStyleSheet(() => ({
  screen: { flex: 1, backgroundColor: C.bg },
  stickyHeader: {},
  // PageList keeps the header outside its FlatList so Android can enable
  // removeClippedSubviews. The overlay is inset like the old content padding.
  headerOverlay: {
    position: 'absolute',
    top: 0,
    left: layout.screenGutter,
    right: layout.screenGutter,
    zIndex: 2,
  },
  stickyHeaderSolid: { backgroundColor: C.bg },
  headerInset: { height: PAGE_HEADER_TOP_PADDING, backgroundColor: C.bg },
  // Full-bleed paper sheet under the header. The content column is inset by
  // the screen gutter, so card elevation shadows used to peek through that
  // gutter on both sides after the compact header appeared. This sheet
  // extends the header background to the physical screen edges.
  headerBleed: {
    position: 'absolute',
    top: 0,
    left: -layout.screenGutter,
    right: -layout.screenGutter,
    backgroundColor: C.bg,
  },
  // Kept out of the animated wrapper's height constraint so its measured
  // height is always the natural content height for the current state.
  headerMeasure: { position: 'absolute', top: 0, left: 0, right: 0 },
  headerClip: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    overflow: 'hidden',
  },
  headerSurface: { backgroundColor: C.bg },
  // A short fade right under the compact header hides the hard cut of a row
  // that is only partially scrolled in. Height is split into equal strips.
  headerFade: { position: 'absolute', left: 0, right: 0, height: 20 },
  headerFadeStep: { height: 4, backgroundColor: C.bg },
  scrollView: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenGutter,
    paddingTop: layout.screenTop,
    paddingBottom: layout.screenBottom,
  },
  contentWithHeader: { paddingTop: 0 },
  footer: {
    borderTopWidth: 1,
    borderTopColor: C.line,
    backgroundColor: C.bg,
    paddingHorizontal: layout.screenGutter,
    paddingTop: 10,
    paddingBottom: 12,
  },
}));

export default styles;
