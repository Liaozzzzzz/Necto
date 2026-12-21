import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  aboutFooter: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    paddingTop: 12,
    marginTop: 4,
  },
  aboutBrand: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 2.2,
    color: C.ink,
  },
  aboutTagline: {fontSize: 10, color: C.faint, marginTop: 2},
});
export default styles;
