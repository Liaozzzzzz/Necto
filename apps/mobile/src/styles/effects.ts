import type { ViewStyle } from 'react-native';
import { C } from '@/constants/theme';

/**
 * One focus treatment for every text-like control. It must be resolved while
 * a themed stylesheet is built, so it reads the currently active palette.
 */
export function focusRing(): ViewStyle {
  return {
    borderColor: C.vermilion,
    shadowColor: C.vermilion,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.2,
    shadowRadius: 3,
    elevation: 2,
  };
}
