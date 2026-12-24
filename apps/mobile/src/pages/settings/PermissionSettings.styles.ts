import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  flex: {flex: 1, minWidth: 0},
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: 7,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
  },
  headLabel: {fontSize: 10, fontWeight: '700', color: C.muted},
  headColumn: {
    width: 66,
    fontSize: 10,
    fontWeight: '700',
    color: C.muted,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
  },
  categoryName: {fontSize: 12.5, fontWeight: '700', color: C.ink},
  column: {width: 66, alignItems: 'stretch'},
  toggle: {
    borderRadius: 16,
    paddingVertical: 5,
    paddingHorizontal: 6,
    backgroundColor: C.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleOn: {backgroundColor: C.accentSoft},
  toggleDisabled: {opacity: 0.5},
  togglePressed: {opacity: 0.75},
  toggleText: {fontSize: 10, fontWeight: '700', color: C.muted},
  toggleTextOn: {color: C.accent},
});

export default styles;
