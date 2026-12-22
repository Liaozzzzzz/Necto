import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  field: {
    flexDirection: 'row',
    alignItems: 'stretch',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: C.lineStrong,
    borderRadius: 12,
    backgroundColor: C.paperRaised,
  },
  fieldFocused: {
    borderColor: C.vermilion,
    shadowColor: C.vermilion,
    shadowOffset: {width: 0, height: 0},
    shadowOpacity: 0.2,
    shadowRadius: 3,
    elevation: 2,
  },
  fieldInvalid: {borderColor: C.danger},
  disabled: {opacity: 0.45},
  step: {width: 38, alignItems: 'center', justifyContent: 'center'},
  stepPressed: {backgroundColor: C.paperQuiet},
  stepText: {fontSize: 18, lineHeight: 21, fontWeight: '600', color: C.muted},
  stepTextDisabled: {opacity: 0.3},
  input: {
    flex: 1,
    minWidth: 42,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: C.divider,
    paddingHorizontal: 0,
    paddingVertical: 9,
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '600',
    color: C.ink,
    includeFontPadding: false,
  },
});

export default styles;
