import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: C.bg,
  },
  wordmark: {flex: 1, flexDirection: 'row', alignItems: 'baseline'},
  brand: {fontSize: 18, fontWeight: '800', letterSpacing: 1.8, color: C.ink},
  slash: {fontSize: 15, color: C.faint, marginHorizontal: 7},
  crumb: {flexShrink: 1, fontSize: 12, fontWeight: '600', color: C.muted},
});
export default styles;
