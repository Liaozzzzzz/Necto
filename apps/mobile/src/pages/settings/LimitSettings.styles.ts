import {C, createThemedStyleSheet} from '@/constants/theme';

const styles = createThemedStyleSheet(() => ({
  group: {marginBottom: 14},
  groupLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.8,
    color: C.muted,
    marginLeft: 4,
    marginBottom: 7,
  },
}));

export default styles;
