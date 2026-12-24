import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(20,30,25,0.45)',
    justifyContent: 'center',
    padding: 22,
  },
  card: {backgroundColor: C.card, borderRadius: 18, padding: 20},
  title: {
    fontSize: 20,
    lineHeight: 27,
    fontWeight: '700',
    color: C.ink,
    marginTop: 2,
    marginBottom: 6,
  },
  description: {fontSize: 12, lineHeight: 18, color: C.muted},
  label: {
    fontSize: 11.5,
    fontWeight: '700',
    color: C.ink,
    marginTop: 14,
    marginBottom: 2,
  },
  input: {marginTop: 4},
  errorBox: {
    backgroundColor: C.dangerSoft,
    borderRadius: 10,
    padding: 10,
    marginTop: 10,
  },
  errorText: {color: C.danger, fontSize: 12, lineHeight: 17},
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 18,
  },
  action: {flex: 1},
});

export default styles;
