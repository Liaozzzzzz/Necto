import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  toolbar: {flexDirection: 'row', alignItems: 'center', gap: 8},
  search: {flex: 1, paddingVertical: 9},
  count: {fontSize: 10.5, color: C.faint, marginTop: 7, marginBottom: 2},
  listPanel: {padding: 0, marginTop: 12, overflow: 'hidden'},
  entryBorder: {borderTopWidth: 1, borderTopColor: C.divider},
  footnote: {
    fontSize: 10,
    lineHeight: 16,
    color: C.faint,
    paddingHorizontal: 4,
  },
});
export default styles;
