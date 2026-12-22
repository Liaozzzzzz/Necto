import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  input: {
    borderWidth: 1,
    borderColor: C.lineStrong,
    borderRadius: 12,
    backgroundColor: C.paperRaised,
    color: C.ink,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 13,
  },
  focused: {
    borderColor: C.vermilion,
    shadowColor: C.vermilion,
    shadowOffset: {width: 0, height: 0},
    shadowOpacity: 0.2,
    shadowRadius: 3,
    elevation: 2,
  },
  disabled: {opacity: 0.5},
});

export default styles;
