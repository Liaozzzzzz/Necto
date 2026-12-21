import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  button: {
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
  },
  button_primary: {backgroundColor: C.accent},
  button_secondary: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
  },
  button_ghost: {backgroundColor: 'transparent'},
  button_danger: {
    borderWidth: 1,
    borderColor: C.danger,
    backgroundColor: C.dangerSoft,
  },
  buttonCompact: {
    borderRadius: 9,
    paddingVertical: 6,
    paddingHorizontal: 10,
    minHeight: 30,
  },
  buttonDisabled: {opacity: 0.45},
  buttonPressed: {opacity: 0.75},
  buttonText: {
    fontWeight: '700',
    fontSize: 12,
    lineHeight: 17,
    includeFontPadding: false,
  },
  buttonText_primary: {color: C.white},
  buttonText_secondary: {color: C.ink},
  buttonText_ghost: {color: C.accent},
  buttonText_danger: {color: C.danger},
  buttonTextCompact: {fontSize: 11},
  content: {flexDirection: 'row', alignItems: 'center', gap: 4},
});

export default styles;
