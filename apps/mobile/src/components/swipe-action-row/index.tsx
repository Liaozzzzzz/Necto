import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
} from 'react-native';
import {Swipeable} from 'react-native-gesture-handler';
import {C} from '@/constants/theme';
import styles, {SWIPE_ACTION_WIDTH} from './styles';

export {SWIPE_ACTION_WIDTH};

export type SwipeActionTone = 'primary' | 'secondary' | 'gold' | 'danger';

export interface SwipeAction {
  key: string;
  label: string;
  accessibilityLabel?: string;
  icon: (color: string) => ReactNode;
  onPress: () => void;
  tone?: SwipeActionTone;
  disabled?: boolean;
  busy?: boolean;
  testID?: string;
}

function toneColors(tone: SwipeActionTone): {
  color: string;
  backgroundColor: string;
} {
  switch (tone) {
    case 'primary':
      return {color: C.white, backgroundColor: C.accent};
    case 'danger':
      return {color: C.danger, backgroundColor: C.dangerSoft};
    case 'gold':
      return {color: C.gold, backgroundColor: C.goldSoft};
    default:
      // Secondary actions stay neutral so the solid primary action and the
      // soft-red destructive action remain visually distinct from them.
      return {color: C.ink, backgroundColor: C.paperQuiet};
  }
}

function SwipeActionButton({
  action,
  width,
}: {
  action: SwipeAction;
  width: number;
}) {
  const colors = toneColors(action.tone ?? 'secondary');

  return (
    <Pressable
      testID={action.testID}
      accessibilityRole="button"
      accessibilityLabel={action.accessibilityLabel ?? action.label}
      accessibilityState={{disabled: action.disabled === true}}
      disabled={action.disabled}
      onPress={action.onPress}
      style={({pressed}) => [
        styles.swipeAction,
        {width, backgroundColor: colors.backgroundColor},
        action.disabled && styles.disabled,
        pressed && styles.actionPressed,
      ]}>
      {action.busy ? (
        <ActivityIndicator size="small" color={colors.color} />
      ) : (
        action.icon(colors.color)
      )}
      <Text
        numberOfLines={1}
        style={[styles.swipeActionText, {color: colors.color}]}>
        {action.label}
      </Text>
    </Pressable>
  );
}

/**
 * Generic controlled swipe-to-reveal-action row. Gesture tracking and the
 * trailing action tray live here so other screens can reuse the same native
 * swipe behavior without reimplementing width measurement or open state.
 */
export function SwipeActionRow({
  actions,
  open,
  onOpenChange,
  actionsTestID,
  actionWidth = SWIPE_ACTION_WIDTH,
  children,
}: {
  actions: SwipeAction[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actionsTestID?: string;
  actionWidth?: number;
  children: ReactNode;
}) {
  const swipeableRef = useRef<Swipeable>(null);
  const internallyOpenRef = useRef(false);
  const trayWidth = actions.length * actionWidth;

  useEffect(() => {
    if (open === internallyOpenRef.current) return;
    internallyOpenRef.current = open;
    if (open) {
      swipeableRef.current?.openRight();
    } else {
      swipeableRef.current?.close();
    }
  }, [open]);

  const handleSwipeOpen = useCallback(() => {
    internallyOpenRef.current = true;
    onOpenChange(true);
  }, [onOpenChange]);

  const handleSwipeClose = useCallback(() => {
    internallyOpenRef.current = false;
    onOpenChange(false);
  }, [onOpenChange]);

  // Keep the tray element stable across Swipeable's internal animation-frame
  // renders. Without this, every spring frame rebuilt all action Pressables,
  // which made the gesture visibly stutter.
  const actionTray = useMemo(
    () => (
      <View
        testID={actionsTestID}
        style={[styles.actionTray, {width: trayWidth}]}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
        {actions.map(action => (
          <SwipeActionButton
            key={action.key}
            action={action}
            width={actionWidth}
          />
        ))}
      </View>
    ),
    [actions, actionsTestID, open, actionWidth, trayWidth],
  );

  return (
    <Swipeable
      ref={swipeableRef}
      overshootRight={false}
      rightThreshold={trayWidth * 0.45}
      // State updates start a parent-list re-render. Apply them only after the
      // native spring finishes so the snapping animation stays on the UI thread.
      onSwipeableOpen={handleSwipeOpen}
      onSwipeableClose={handleSwipeClose}
      renderRightActions={() => actionTray}>
      {children}
    </Swipeable>
  );
}

export default SwipeActionRow;
