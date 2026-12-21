import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  tabBar: {
    flexDirection: 'row',
    backgroundColor: C.card,
    borderTopWidth: 1,
    borderTopColor: C.line,
    paddingHorizontal: 7,
    paddingTop: 7,
    elevation: 12,
    shadowColor: C.ink,
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: -3},
  },
  tab: {flex: 1, alignItems: 'center', paddingVertical: 2},
  tabPressed: {opacity: 0.65},
  tabGlyphWrap: {
    width: 32,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    fontSize: 10,
    lineHeight: 15,
    fontWeight: '600',
    color: C.muted,
    marginTop: 1,
  },
  tabLabelActive: {color: C.accent, fontWeight: '800'},
});

export default styles;
