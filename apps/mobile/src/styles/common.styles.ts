import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

export const ui = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 10},
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.4,
    color: C.muted,
    marginBottom: 4,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  body: {fontSize: 12, lineHeight: 18, color: C.muted, marginBottom: 8},
  footnote: {fontSize: 10, lineHeight: 15, color: C.faint, marginTop: 8},
  input: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    backgroundColor: C.paperInput,
    color: C.ink,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
});
