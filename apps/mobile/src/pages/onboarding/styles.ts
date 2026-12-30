
import {C, createThemedStyleSheet} from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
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
  embeddedCard: {
    borderTopWidth: 1,
    borderTopColor: C.line,
    paddingTop: 16,
    marginTop: 16,
  },
  mono: {fontFamily: 'monospace', fontSize: 11},
  row: {flexDirection: 'row', gap: 10, marginTop: 10},
  flexButton: {flex: 1},
  lanCount: {fontSize: 11, fontWeight: '600', color: C.ink, flex: 1},
  lanEmpty: {fontSize: 11, lineHeight: 17, color: C.muted, marginTop: 10},
  lanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
    borderRadius: 12,
    padding: 10,
  },
  lanMain: {flex: 1, minWidth: 0},
  lanName: {fontSize: 12, fontWeight: '700', color: C.ink},
  loading: {alignItems: 'center', paddingVertical: 50},
  version: {fontSize: 10, textAlign: 'center', color: C.faint, marginTop: 4},
}));

export default styles;
