import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  inputRow: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4},
  numberInput: {
    minWidth: 88,
    borderWidth: 1,
    borderColor: C.divider,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    fontWeight: '600',
    color: C.ink,
    backgroundColor: C.paperInput,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    marginTop: 16,
    marginBottom: 14,
  },
});
export default styles;
