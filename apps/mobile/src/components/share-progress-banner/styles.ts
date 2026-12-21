import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  shareProgress: {
    marginHorizontal: 14,
    marginTop: 10,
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
    shadowOffset: {width: 0, height: 2},
  },
  shareProgressHead: {flexDirection: 'row', alignItems: 'center', gap: 10},
  shareProgressCopy: {flex: 1},
  shareProgressEyebrow: {
    fontSize: 9,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 1.2,
    color: C.accent,
  },
  shareProgressName: {
    fontSize: 12.5,
    lineHeight: 17,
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
  shareCancelDisabled: {opacity: 0.55},
  shareCancelText: {fontSize: 10.5, fontWeight: '700', color: C.muted},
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
    fontSize: 10,
    lineHeight: 14,
    color: C.faint,
    marginTop: 6,
  },
});
export default styles;
