import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  flexButton: {flex: 1},
  composer: {minHeight: 120, textAlignVertical: 'top'},
  composerActions: {flexDirection: 'row', gap: 10, marginTop: 10},
  formats: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
    marginBottom: 12,
  },
  formatChip: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  formatText: {fontSize: 10, fontWeight: '600', color: C.muted},
});
export default styles;
