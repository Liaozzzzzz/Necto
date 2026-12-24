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
    marginBottom: 6,
  },
  body: {fontSize: 12, lineHeight: 18, color: C.muted, marginBottom: 8},
  deviceBox: {
    marginTop: 10,
    borderRadius: 16,
    backgroundColor: C.paperInput,
    borderWidth: 1,
    borderColor: C.line,
    paddingVertical: 16,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  deviceName: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  deviceId: {
    fontSize: 10.5,
    lineHeight: 16,
    color: C.muted,
    textAlign: 'center',
    fontFamily: 'monospace',
  },
  actions: {flexDirection: 'row', gap: 10, marginTop: 16},
  button: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
  },
  buttonPrimary: {backgroundColor: C.accent},
  buttonQuiet: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
  },
  buttonPrimaryText: {color: C.white, fontWeight: '700', fontSize: 13},
  buttonQuietText: {color: C.ink, fontWeight: '600', fontSize: 12},
  buttonDisabled: {opacity: 0.45},
  buttonPressed: {opacity: 0.75},
});

export default styles;
