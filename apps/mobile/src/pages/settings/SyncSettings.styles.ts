import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  flex: {flex: 1},
  buttonRow: {flexDirection: 'row', gap: 10, marginTop: 4},
  reconnectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
  },
  reconnectSelect: {width: 150},
  reconnectAction: {flex: 1},
  pausedCard: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: '#c7dccd',
    borderRadius: 12,
    backgroundColor: C.accentSoft,
    padding: 14,
  },
  pausedTitle: {fontSize: 12.5, fontWeight: '700', color: C.ink},
  pausedText: {fontSize: 11.5, lineHeight: 17, color: C.muted, marginTop: 4},
  pausedButton: {alignSelf: 'flex-start', marginTop: 12},
});
export default styles;
