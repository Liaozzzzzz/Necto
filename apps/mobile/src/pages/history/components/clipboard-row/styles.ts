import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  entry: {paddingHorizontal: 16, paddingVertical: 14},
  content: {borderRadius: 8},
  pressed: {opacity: 0.65},
  entryTop: {flexDirection: 'row', alignItems: 'center', gap: 8},
  detailHint: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  detailHintText: {
    fontSize: 10.5,
    lineHeight: 15,
    fontWeight: '600',
    color: C.accent,
    includeFontPadding: false,
  },
  entryText: {fontSize: 13, lineHeight: 20, color: C.ink, marginTop: 8},
  topMeta: {
    fontSize: 10,
    lineHeight: 15,
    color: C.faint,
    includeFontPadding: false,
  },
  meta: {
    fontSize: 10,
    lineHeight: 15,
    color: C.faint,
    marginTop: 5,
    includeFontPadding: false,
  },
  entryActions: {flexDirection: 'row', gap: 4, marginTop: 9, marginLeft: -6},
  copyButton: {borderWidth: 1, borderColor: C.accent},
});
export default styles;
