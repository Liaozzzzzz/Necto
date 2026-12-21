import {StyleSheet} from 'react-native';
import {C} from '@/constants/theme';

const styles = StyleSheet.create({
  emptyState: {
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 30,
  },
  emptyGlyph: {
    width: 48,
    height: 48,
    borderRadius: 15,
    backgroundColor: C.bg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 13,
  },
  emptyGlyphText: {fontSize: 22, color: C.muted},
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
  },
  emptyDescription: {
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    textAlign: 'center',
    marginTop: 5,
  },
  emptyAction: {marginTop: 14},
});

export default styles;
