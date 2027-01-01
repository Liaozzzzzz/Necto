import { C, createThemedStyleSheet } from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  providerRoot: { flex: 1 },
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
    shadowOffset: { width: 0, height: 4 },
  },
  toastSuccess: { backgroundColor: C.ink, borderColor: C.ink },
  toastInfo: { backgroundColor: C.goldSoft, borderColor: C.gold },
  toastDanger: { backgroundColor: C.dangerSoft, borderColor: C.danger },
  toastMark: { paddingTop: 1 },
  toastMessage: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '600',
  },
  toastMessageSuccess: { color: C.card },
  toastMessageInfo: { color: C.gold },
  toastMessageDanger: { color: C.danger },
  toastClose: { paddingHorizontal: 4, paddingVertical: 1 },
}));
export default styles;
