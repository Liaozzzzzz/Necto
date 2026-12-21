import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  tag: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'transparent',
    paddingHorizontal: 8,
    paddingVertical: 3,
    minWidth: 48,
    minHeight: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tagOut: {backgroundColor: C.accentSoft, borderColor: C.accentSoft},
  tagIn: {backgroundColor: C.goldSoft, borderColor: C.goldSoft},
  tagText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    includeFontPadding: false,
  },
});

export default styles;
