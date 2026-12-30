import React from 'react';
import {Circle, Path, Rect, Svg} from 'react-native-svg';
import {type StyleProp, type ViewStyle} from 'react-native';
import {C} from '@/constants/theme';

/**
 * Every icon in the app is defined here. All glyphs use the same 24px SVG
 * viewBox, inherit the active theme color, and are decorative unless their
 * parent control supplies an accessible label.
 */
export const ICON_NAMES = [
  'chevron-left',
  'chevron-right',
  'check',
  'close',
  'plus',
  'minus',
  'search',
  'inbox',
  'alert',
  'qr-code',
  'scan',
  'device-phone',
  'device-desktop',
  'device-web',
  'device-unknown',
  'overview',
  'content',
  'devices',
  'settings',
  'text',
  'link',
  'html',
  'rich-text',
  'image',
  'color',
  'file',
  'copy',
  'share',
  'pin',
  'delete',
  'sync',
  'battery',
  'permissions',
  'notifications',
  'appearance',
  'info',
  'received',
  'sent',
] as const;

export type IconName = (typeof ICON_NAMES)[number];

function iconContent(
  name: IconName,
  color: string,
  active: boolean,
): React.ReactNode {
  const filled = active ? color : 'none';

  switch (name) {
    case 'chevron-left':
      return <Path d="M15 5l-7 7 7 7" />;
    case 'chevron-right':
      return <Path d="M9 5l7 7-7 7" />;
    case 'check':
      return <Path d="M5 12.5l4.2 4.2L19 7" />;
    case 'close':
      return <Path d="M6 6l12 12M18 6L6 18" />;
    case 'plus':
      return <Path d="M12 5v14M5 12h14" />;
    case 'minus':
      return <Path d="M5 12h14" />;
    case 'search':
      return (
        <>
          <Circle cx="10.5" cy="10.5" r="6.5" />
          <Path d="M15.3 15.3L21 21" />
        </>
      );
    case 'inbox':
      return (
        <>
          <Path d="M4 13l2.5-7h11L20 13v6H4z" />
          <Path d="M4 13h5l1.5 2.5h3L15 13h5" />
        </>
      );
    case 'alert':
      return (
        <>
          <Circle cx="12" cy="12" r="8.5" />
          <Path d="M12 7.5v5.5M12 16.5h.01" />
        </>
      );
    case 'qr-code':
      return (
        <>
          <Rect x="3" y="3" width="7" height="7" rx="1.4" />
          <Rect x="14" y="3" width="7" height="7" rx="1.4" />
          <Rect x="3" y="14" width="7" height="7" rx="1.4" />
          <Path d="M6 6h1M15 6h2M6 15h2M14 14h3v3h-3zM20 14v3M14 20h2M19 19h2v2" />
        </>
      );
    case 'scan':
      return (
        <Path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4M4 12h16" />
      );
    case 'device-phone':
      return (
        <>
          <Rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
          <Path d="M10.5 18.5h3" />
        </>
      );
    case 'device-desktop':
      return (
        <>
          <Rect x="3" y="4" width="18" height="12" rx="2" />
          <Path d="M8 20h8M12 16v4" />
        </>
      );
    case 'device-web':
      return (
        <>
          <Circle cx="12" cy="12" r="8.5" />
          <Path d="M3.5 12h17M12 3.5c2.5 2.5 3.7 5.3 3.7 8.5s-1.2 6-3.7 8.5c-2.5-2.5-3.7-5.3-3.7-8.5S9.5 6 12 3.5Z" />
        </>
      );
    case 'device-unknown':
      return (
        <>
          <Rect
            x="5"
            y="5"
            width="14"
            height="14"
            rx="4"
            strokeDasharray="2.5 2.5"
          />
          <Path d="M9.5 12h5M12 9.5v5" />
        </>
      );
    case 'overview':
      return (
        <>
          <Rect x="3" y="3" width="8" height="8" rx="2" fill={filled} />
          <Rect x="13" y="3" width="8" height="8" rx="2" fill={filled} />
          <Rect x="3" y="13" width="8" height="8" rx="2" fill={filled} />
          <Rect x="13" y="13" width="8" height="8" rx="2" fill={filled} />
        </>
      );
    case 'content':
      return (
        <>
          <Rect x="5" y="3" width="12" height="16" rx="2.5" />
          <Rect
            x="9"
            y="7"
            width="11"
            height="14"
            rx="2.5"
            fill={active ? color : C.card}
          />
          <Path d="M13 12h4M13 16h4" stroke={active ? C.card : color} />
        </>
      );
    case 'devices':
      return (
        <>
          <Rect x="3" y="4" width="18" height="12" rx="2" fill={filled} />
          <Path d="M8 20h8M12 16v4" />
        </>
      );
    case 'settings':
      return (
        <>
          <Path d="M4 7h16M4 12h16M4 17h16" />
          <Circle cx="8" cy="7" r="2" fill={active ? color : C.card} />
          <Circle cx="15" cy="12" r="2" fill={active ? color : C.card} />
          <Circle cx="9" cy="17" r="2" fill={active ? color : C.card} />
        </>
      );
    case 'text':
      return <Path d="M5 6h14M12 6v12" />;
    case 'link':
      return (
        <Path d="M10.2 13.8l3.6-3.6M9 11.5l-1.9 1.9a3.2 3.2 0 104.5 4.5l1.9-1.9M15 12.5l1.9-1.9a3.2 3.2 0 00-4.5-4.5l-1.9 1.9" />
      );
    case 'html':
      return <Path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6.5l-3 11" />;
    case 'rich-text':
      return <Path d="M5 7h14M5 12h10M5 17h13" />;
    case 'image':
      return (
        <>
          <Rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
          <Circle cx="8.5" cy="9" r="1.3" fill={color} stroke="none" />
          <Path d="M4.5 17l4.8-4.4 3.2 2.8 2.4-2.1 4.6 4" />
        </>
      );
    case 'color':
      return (
        <Path d="M12 3.5s5.5 6 5.5 10a5.5 5.5 0 11-11 0c0-4 5.5-10 5.5-10z" />
      );
    case 'file':
      return (
        <>
          <Path d="M6.5 3.5h7l4 4v13h-11z" />
          <Path d="M13.5 3.5v4h4M9.5 12h5M9.5 15.5h5" />
        </>
      );
    case 'copy':
      return (
        <>
          <Rect x="8" y="8" width="11" height="11" rx="2.2" />
          <Path d="M16 8V6.2A1.2 1.2 0 0014.8 5H6.2A1.2 1.2 0 005 6.2v8.6A1.2 1.2 0 006.2 16H8" />
        </>
      );
    case 'share':
      return <Path d="M12 14.5V4M8 8l4-4 4 4M5 13.5V19h14v-5.5" />;
    case 'pin':
      return (
        <>
          <Path d="M9 4.5h6l-1 4.8 2.8 2.7H7.2L10 9.3 9 4.5z" fill={filled} />
          <Path d="M12 12v7.5" />
        </>
      );
    case 'delete':
      return <Path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12M10 11v5M14 11v5" />;
    case 'sync':
      return (
        <Path d="M20 11a8 8 0 00-14.9-4M4 4v4h4M4 13a8 8 0 0014.9 4M20 20v-4h-4" />
      );
    case 'battery':
      return (
        <>
          <Rect x="3" y="7" width="16" height="10" rx="2" />
          <Path d="M21 10.5v3M11.5 9L9 13h3l-1 2.5 3.5-4h-3z" />
        </>
      );
    case 'permissions':
      return (
        <>
          <Path d="M12 3l7 3v5c0 4.4-2.7 8.1-7 10-4.3-1.9-7-5.6-7-10V6z" />
          <Path d="M8.5 12l2.4 2.4 4.6-5" />
        </>
      );
    case 'notifications':
      return (
        <>
          <Path d="M6 17h12l-1.5-2.5V10a4.5 4.5 0 00-9 0v4.5zM10 20h4M12 3v1.5" />
        </>
      );
    case 'appearance':
      return (
        <>
          <Circle cx="12" cy="12" r="8.5" />
          <Path d="M12 3.5a8.5 8.5 0 010 17z" fill={color} stroke="none" />
        </>
      );
    case 'info':
      return (
        <>
          <Circle cx="12" cy="12" r="8.5" />
          <Path d="M12 11v5M12 8h.01" />
        </>
      );
    case 'received':
      // Same downward-into-tray glyph as the desktop download icon.
      return (
        <>
          <Path d="M12 3v12M7.5 10.5L12 15l4.5-4.5" />
          <Path d="M4 20h16" />
        </>
      );
    case 'sent':
      // Same upward-from-tray glyph as the desktop upload icon.
      return (
        <>
          <Path d="M12 16V4M7.5 8.5L12 4l4.5 4.5" />
          <Path d="M4 20h16" />
        </>
      );
  }
}

export function deviceIconName(platform: number): IconName {
  switch (platform) {
    case 3:
      return 'device-phone';
    case 4:
      return 'device-desktop';
    case 5:
      return 'device-web';
    case 0:
    case 1:
    case 2:
      return 'device-desktop';
    default:
      return 'device-unknown';
  }
}

export function Icon({
  name,
  size = 20,
  color = C.muted,
  active = false,
  strokeWidth = 1.8,
  style,
  testID,
}: {
  name: IconName;
  size?: number;
  color?: string;
  /** Filled state for the tab bar and pin action. */
  active?: boolean;
  strokeWidth?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  return (
    <Svg
      testID={testID}
      style={[{width: size, height: size}, style]}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {iconContent(name, color, active)}
    </Svg>
  );
}

export default Icon;
