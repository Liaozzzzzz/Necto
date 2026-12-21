import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  pageHeading: {marginBottom: 16},
  pageTitle: {
    fontSize: 27,
    lineHeight: 33,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.5,
  },
  pageDescription: {fontSize: 12, lineHeight: 19, color: C.muted, marginTop: 6},
});

export default styles;
