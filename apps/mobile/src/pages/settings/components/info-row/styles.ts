
import {C, createThemedStyleSheet} from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 14,
    borderBottomWidth: 1,
    borderBottomColor: C.divider,
    paddingVertical: 9,
  },
  infoRowLast: {borderBottomWidth: 0},
  infoLabel: {fontSize: 11, color: C.faint, paddingTop: 1},
  infoValue: {
    flex: 1,
    textAlign: 'right',
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    color: C.ink,
  },
  mono: {fontFamily: 'monospace', fontSize: 10.5, lineHeight: 16},
}));

export default styles;
