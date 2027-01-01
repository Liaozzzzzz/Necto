import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Pressable, Text, View } from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { C } from '@/constants/theme';
import styles, { SWIPE_ACTION_WIDTH } from './styles';

export { SWIPE_ACTION_WIDTH };

export type SwipeActionTone = 'primary' | 'secondary' | 'gold' | 'danger';

/** One button in the trailing action tray. */
export interface SwipeActionItem {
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
      return { color: C.white, backgroundColor: C.accent };
    case 'danger':
      return { color: C.danger, backgroundColor: C.dangerSoft };
    case 'gold':
      return { color: C.gold, backgroundColor: C.goldSoft };
    default:
      // Secondary actions stay neutral so the solid primary action and the
      // soft-red destructive action remain visually distinct from them.
      return { color: C.ink, backgroundColor: C.paperQuiet };
  }
}

function SwipeActionButton({ action, width }: { action: SwipeActionItem; width: number }) {
  const colors = toneColors(action.tone ?? 'secondary');

  return (
    <Pressable
      testID={action.testID}
      accessibilityRole="button"
      accessibilityLabel={action.accessibilityLabel ?? action.label}
      accessibilityState={{ disabled: action.disabled === true }}
      disabled={action.disabled}
      onPress={action.onPress}
      style={({ pressed }) => [
        styles.swipeAction,
        { width, backgroundColor: colors.backgroundColor },
        action.disabled && styles.disabled,
        pressed && styles.actionPressed,
      ]}
    >
      {action.busy ? <ActivityIndicator size="small" color={colors.color} /> : action.icon(colors.color)}
      <Text numberOfLines={1} style={[styles.swipeActionText, { color: colors.color }]}>
        {action.label}
      </Text>
    </Pressable>
  );
}

/**
 * Ant-style swipe-to-reveal actions. The tray sits behind the row and is
 * exposed by the row's own horizontal movement, so the buttons follow the
 * finger exactly. Gesture tracking and the tray layout live here so screens
 * can reuse the same native swipe behavior.
 */
export function SwipeAction({
  actions,
  open,
  onOpenChange,
  onSwipeStart,
  actionsTestID,
  actionWidth = SWIPE_ACTION_WIDTH,
  children,
}: {
  actions: SwipeActionItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fired once when an opening drag begins; used to collapse any other open row. */
  onSwipeStart?: () => void;
  actionsTestID?: string;
  actionWidth?: number;
  children: ReactNode;
}) {
  const swipeableRef = useRef<Swipeable>(null);
  const internallyOpenRef = useRef(false);
  const dragStartedRef = useRef(false);
  const trayWidth = actions.length * actionWidth;
  // Lazy tray: unswiped rows keep only the fixed-width container (needed for
  // stable Swipeable geometry) and do not build the buttons or their SVGs.
  // The buttons mount the moment a drag begins, while the row still covers
  // them, so they are revealed by the row sliding — no pop, no opacity fade.
  const [trayActive, setTrayActive] = useState(open);
  const showTray = open || trayActive;

  useEffect(() => {
    if (open === internallyOpenRef.current) return;
    internallyOpenRef.current = open;
    if (open) {
      setTrayActive(true);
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
    dragStartedRef.current = false;
    setTrayActive(false);
    onOpenChange(false);
  }, [onOpenChange]);

  // Ant-style reveal: the tray lives behind the row and is exposed by the row's
  // own horizontal movement. The buttons mount lazily at drag-start, so their
  // opacity is ramped from the native swipe progress to mask the mount and keep
  // the appearance synced to the finger (no hard pop, no JS-timed fade).
  const renderActionTray = useCallback(
    (progress: Parameters<NonNullable<React.ComponentProps<typeof Swipeable>['renderRightActions']>>[0]) => (
      <View
        testID={actionsTestID}
        style={[styles.actionTray, { width: trayWidth }]}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      >
        {showTray ? (
          <Animated.View
            style={[
              styles.actionTrayContent,
              {
                opacity: progress.interpolate({
                  inputRange: [0, 0.3],
                  outputRange: [0, 1],
                  extrapolate: 'clamp',
                }),
              },
            ]}
          >
            {actions.map((action) => (
              <SwipeActionButton key={action.key} action={action} width={actionWidth} />
            ))}
          </Animated.View>
        ) : null}
      </View>
    ),
    [actions, actionsTestID, open, showTray, actionWidth, trayWidth],
  );

  return (
    <Swipeable
      ref={swipeableRef}
      overshootRight={false}
      // Snap open once the gesture passes half the tray; shorter gestures
      // follow the finger and spring back on release.
      rightThreshold={trayWidth * 0.5}
      onSwipeableWillOpen={() => {
        dragStartedRef.current = false;
      }}
      onSwipeableOpenStartDrag={() => {
        // Collapse any other open row as soon as this row starts moving, but
        // do NOT set open=true here: that would force openRight() instantly
        // and defeat the finger-following gesture.
        if (!dragStartedRef.current) {
          dragStartedRef.current = true;
          setTrayActive(true);
          onSwipeStart?.();
        }
      }}
      // State updates start a parent-list re-render. Apply them only after the
      // native spring finishes so the snapping animation stays on the UI thread.
      onSwipeableOpen={handleSwipeOpen}
      onSwipeableClose={handleSwipeClose}
      renderRightActions={renderActionTray}
    >
      {children}
    </Swipeable>
  );
}

export default SwipeAction;
