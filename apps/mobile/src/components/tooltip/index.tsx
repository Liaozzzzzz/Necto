import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import styles from './styles';

type Placement = 'top' | 'bottom';
type Anchor = { x: number; y: number; width: number; height: number };

interface TooltipRequest {
  title: string;
  anchor: Anchor | null;
  placement: Placement;
}

interface TooltipContextValue {
  show: (request: TooltipRequest) => void;
  hide: () => void;
}

const TooltipContext = createContext<TooltipContextValue>({
  show: () => undefined,
  hide: () => undefined,
});

const MAX_WIDTH = 260;
const EDGE = 8;
const GAP = 8;

/**
 * Renders tooltips in an overlay outside the scroll views and without a
 * Modal window, so opening one never blocks page scrolling. Any touch hides
 * the current tooltip; the page still receives that touch normally.
 */
export function TooltipProvider({ children }: { children: React.ReactNode }) {
  const [request, setRequest] = useState<TooltipRequest | null>(null);
  const hide = useCallback(() => setRequest(null), []);
  const value = useMemo(() => ({ show: setRequest, hide }), [hide]);
  return (
    <TooltipContext.Provider value={value}>
      <View style={styles.provider} onTouchStart={hide}>
        {children}
        {request ? <TooltipOverlay request={request} /> : null}
      </View>
    </TooltipContext.Provider>
  );
}

function TooltipOverlay({ request }: { request: TooltipRequest }) {
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [bubble, setBubble] = useState<{ width: number; height: number } | null>(null);
  const { anchor: rawAnchor, placement } = request;
  // The overlay lives inside the safe-area view, while measureInWindow returns
  // window coordinates; shift the anchor into the overlay's coordinate space.
  const anchor = rawAnchor ? { ...rawAnchor, x: rawAnchor.x - insets.left, y: rawAnchor.y - insets.top } : null;
  const viewportWidth = screenWidth - insets.left - insets.right;
  const viewportHeight = screenHeight - insets.top;

  const bubbleWidth = bubble?.width ?? Math.min(MAX_WIDTH, viewportWidth - EDGE * 2);
  const bubbleHeight = bubble?.height ?? 0;
  const anchorPoint = anchor ?? { x: viewportWidth / 2, y: viewportHeight / 2, width: 0, height: 0 };
  let top = anchorPoint.y - bubbleHeight - GAP;
  let left = Math.max(EDGE, Math.min(anchorPoint.x - bubbleWidth / 2, viewportWidth - bubbleWidth - EDGE));
  let arrowLeft = EDGE;
  let above = placement === 'top';

  if (anchor) {
    const canAbove = anchor.y - bubbleHeight - GAP >= EDGE;
    const canBelow = anchor.y + anchor.height + bubbleHeight + GAP <= viewportHeight - EDGE;
    if (above ? !canAbove && canBelow : !canBelow && canAbove) above = !above;
    top = above ? anchor.y - bubbleHeight - GAP : anchor.y + anchor.height + GAP;
    const center = anchor.x + anchor.width / 2;
    left = Math.max(EDGE, Math.min(center - bubbleWidth / 2, viewportWidth - bubbleWidth - EDGE));
    arrowLeft = Math.max(12, Math.min(center - left - 4, bubbleWidth - 20));
  }

  function measureBubble(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    setBubble((current) =>
      current && current.width === width && current.height === height ? current : { width, height },
    );
  }

  return (
    <View pointerEvents="none" style={styles.overlay}>
      <View
        onLayout={measureBubble}
        style={[styles.bubble, { left, top, maxWidth: MAX_WIDTH, opacity: anchor && bubble ? 1 : 0 }]}
      >
        <Text style={styles.title}>{request.title}</Text>
        <View style={[styles.arrow, above ? styles.arrowBottom : styles.arrowTop, { left: arrowLeft }]} />
      </View>
    </View>
  );
}

/**
 * Touch-friendly Tooltip following Ant Design's model: the trigger opens a
 * small text bubble anchored to it, with a pointer arrow. It is not a modal
 * dialog: there is no title row, close button or unrelated backdrop.
 */
export function Tooltip({
  title,
  children,
  placement = 'top',
  label,
}: {
  title: string;
  children: React.ReactNode;
  placement?: Placement;
  label?: string;
}) {
  const { t } = useTranslation();
  const context = useContext(TooltipContext);
  const triggerRef = useRef<View>(null);

  function show() {
    context.show({ title, anchor: null, placement });
    const node = triggerRef.current;
    if (node && typeof node.measureInWindow === 'function') {
      node.measureInWindow((x, y, width, height) => {
        context.show({ title, anchor: { x, y, width, height }, placement });
      });
    }
  }

  return (
    <Pressable
      ref={triggerRef}
      accessibilityRole="button"
      accessibilityLabel={label ?? t('common:more-info')}
      hitSlop={10}
      onPress={show}
    >
      {children}
    </Pressable>
  );
}
