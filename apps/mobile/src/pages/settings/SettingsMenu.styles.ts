import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  menuPanel: {padding: 0, overflow: 'hidden'},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  rowBorder: {borderBottomWidth: 1, borderBottomColor: C.divider},
  pressed: {backgroundColor: C.paperQuiet},
  glyph: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.paperQuiet,
  },
  glyphText: {fontSize: 16, fontWeight: '700', color: C.accent},
  copy: {flex: 1, minWidth: 0},
  title: {fontSize: 13, fontWeight: '700', color: C.ink},
  summary: {fontSize: 10.5, lineHeight: 15, color: C.muted, marginTop: 2},
});
export default styles;
