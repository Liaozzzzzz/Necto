import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  switcher: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 16,
    backgroundColor: C.paperQuiet,
    padding: 4,
    marginBottom: 14,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 11,
    paddingVertical: 8,
  },
  tabActive: {
    backgroundColor: C.card,
    elevation: 1,
    shadowColor: C.ink,
    shadowOpacity: 0.08,
    shadowRadius: 5,
    shadowOffset: {width: 0, height: 2},
  },
  tabPressed: {opacity: 0.7},
  tabLabel: {fontSize: 11.5, fontWeight: '600', color: C.muted},
  tabLabelActive: {color: C.accent, fontWeight: '800'},
});
export default styles;
