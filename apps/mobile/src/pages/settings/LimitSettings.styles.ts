import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  inputRow: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4},
  numberInput: {width: 132},
  divider: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    marginTop: 16,
    marginBottom: 14,
  },
});
export default styles;
