import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  sensitiveTag: { minHeight: 18, paddingVertical: 0, borderWidth: 0 },
  swipeRow: {
    position: 'relative',
    overflow: 'hidden',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 12,
    backgroundColor: C.card,
  },
  contentPressed: { backgroundColor: C.paperQuiet },
  info: { flex: 1, minWidth: 0 },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 19,
    includeFontPadding: false,
    fontWeight: '600',
    color: C.ink,
  },
  fileName: { fontWeight: '700' },
  statusRow: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    alignItems: 'center',
    gap: 5,
    marginTop: 7,
    minWidth: 0,
  },
  kind: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
    color: C.muted,
    includeFontPadding: false,
  },
  dot: {
    fontSize: 12,
    lineHeight: 18,
    color: C.faint,
    includeFontPadding: false,
  },
  time: {
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    includeFontPadding: false,
  },
  source: {
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    includeFontPadding: false,
  },
  transferStatus: {
    flexShrink: 0,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
    includeFontPadding: false,
  },
  detailsColumn: {
    width: 30,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailArrow: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));

export default styles;
