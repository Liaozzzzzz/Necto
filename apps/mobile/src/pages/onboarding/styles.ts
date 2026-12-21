import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},
  scroll: {padding: 18, paddingBottom: 42},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  brand: {fontSize: 25, fontWeight: '800', color: C.ink, letterSpacing: 2},
  brandSub: {fontSize: 13, fontWeight: '500', color: C.muted, letterSpacing: 0},
  subtitle: {fontSize: 12, color: C.muted, marginTop: 2},
  card: {
    backgroundColor: C.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: C.line,
    padding: 16,
    marginBottom: 14,
  },
  cardTitle: {fontSize: 18, fontWeight: '700', color: C.ink, marginBottom: 6},
  body: {fontSize: 12, lineHeight: 18, color: C.muted, marginBottom: 8},
  footnote: {fontSize: 10, lineHeight: 15, color: C.faint, marginTop: 8},
  mono: {fontFamily: 'monospace', fontSize: 11},
  row: {flexDirection: 'row', gap: 10, marginTop: 10},
  button: {
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonPrimary: {backgroundColor: C.accent, flex: 1},
  buttonPrimaryText: {color: C.white, fontWeight: '700', fontSize: 13},
  buttonQuiet: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
    flex: 1,
  },
  buttonQuietText: {color: C.ink, fontWeight: '600', fontSize: 12},
  buttonDisabled: {opacity: 0.45},
  errorBox: {
    backgroundColor: C.dangerSoft,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  errorText: {color: C.danger, fontSize: 12, lineHeight: 17},
  loading: {alignItems: 'center', paddingVertical: 50},
  version: {fontSize: 10, textAlign: 'center', color: C.faint, marginTop: 4},
});

export default styles;
