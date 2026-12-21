import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  providerRoot: {flex: 1},
  toast: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 80,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    elevation: 14,
    shadowColor: C.ink,
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 4},
  },
  toastSuccess: {backgroundColor: C.ink, borderColor: C.ink},
  toastDanger: {backgroundColor: C.dangerSoft, borderColor: C.danger},
  toastMark: {fontSize: 15, lineHeight: 19, fontWeight: '800'},
  toastMarkSuccess: {color: '#a8d5b9'},
  toastMarkDanger: {color: C.danger},
  toastMessage: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '600',
  },
  toastMessageSuccess: {color: C.card},
  toastMessageDanger: {color: C.danger},
  toastClose: {paddingHorizontal: 4, paddingVertical: 1},
  toastCloseText: {fontSize: 18, lineHeight: 18, fontWeight: '600'},
  toastCloseTextSuccess: {color: C.card},
  toastCloseTextDanger: {color: C.danger},
});
export default styles;
