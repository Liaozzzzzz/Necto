import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  incomingList: {},
  // A horizontal ScrollView defaults to flexGrow: 1 on Android. Without
  // opting out it fills the remaining screen and stretches every card to the
  // viewport height. Keep the strip content-height and let cards size
  // themselves (contentContainerStyle also stops cross-axis stretching).
  transferStrip: { paddingTop: 10, flexGrow: 0, flexShrink: 0 },
  transferStripContent: {
    paddingHorizontal: 14,
    gap: 10,
    alignItems: 'flex-start',
  },
  shareProgress: {
    width: 286,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.card,
    elevation: 2,
    shadowColor: C.ink,
    shadowOpacity: 0.05,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  shareProgressHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  shareProgressCopy: { flex: 1 },
  shareProgressEyebrow: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: C.accent,
  },
  shareProgressName: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '700',
    color: C.ink,
    marginTop: 2,
  },
  shareProgressPercent: {
    fontSize: 12,
    fontWeight: '800',
    color: C.accent,
    fontVariant: ['tabular-nums'],
  },
  shareCancel: {
    marginLeft: 2,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
  },
  shareCancelDisabled: { opacity: 0.55 },
  shareCancelText: { fontSize: 12, fontWeight: '700', color: C.muted },
  shareProgressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: C.divider,
    marginTop: 9,
  },
  shareProgressFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: C.accent,
  },
  shareProgressMeta: {
    fontSize: 12,
    lineHeight: 18,
    color: C.faint,
    marginTop: 6,
  },
  shareTargets: {
    marginTop: 8,
    gap: 7,
  },
  shareTarget: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    paddingTop: 7,
    gap: 5,
  },
  shareTargetHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  shareTargetName: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '700',
    color: C.ink,
  },
  shareTargetState: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  shareTargetTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: C.divider,
  },
  shareTargetFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: C.accent,
  },
}));
export default styles;
