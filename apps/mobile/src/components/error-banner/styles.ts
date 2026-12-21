import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: C.dangerSoft,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  errorMark: {
    color: C.danger,
    fontWeight: '800',
    fontSize: 12,
    lineHeight: 17,
    marginRight: 7,
  },
  errorText: {flex: 1, color: C.danger, fontSize: 12, lineHeight: 17},
});

export default styles;
