import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  flex: {flex: 1},
  permissionRow: {marginTop: 4},
  permissionLabel: {fontSize: 12, fontWeight: '600', color: C.ink},
  permissionValue: {fontSize: 10.5, color: C.muted, marginTop: 2},
});
export default styles;
