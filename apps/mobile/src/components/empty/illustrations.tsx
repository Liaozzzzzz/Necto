import React from 'react';
import { Circle, Path, Rect, Svg } from 'react-native-svg';
import { C } from '@/constants/theme';

export type EmptyIllustrationName = 'inbox' | 'content' | 'devices' | 'search' | 'folder' | 'link';

const WIDTH = 64;
const HEIGHT = 45;

/** Theme-aware empty-state drawings shared by every mobile empty state. */
export function EmptyIllustration({
  name,
  width = WIDTH,
  height = HEIGHT,
}: {
  name: EmptyIllustrationName;
  width?: number;
  height?: number;
}) {
  return (
    <Svg
      width={width}
      height={height}
      viewBox="0 0 96 68"
      fill="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {name === 'content' ? (
        <>
          <Circle cx="83" cy="15" r="5" fill={C.goldSoft} />
          <Rect
            x="43"
            y="10"
            width="34"
            height="43"
            rx="8"
            fill={C.paperQuiet}
            stroke={C.lineStrong}
            strokeWidth="1.2"
          />
          <Rect
            x="19"
            y="15"
            width="40"
            height="43"
            rx="7"
            fill={C.paperRaised}
            stroke={C.lineStrong}
            strokeWidth="1.4"
          />
          <Rect x="27" y="23" width="17" height="5" rx="2.5" fill={C.accentSoft} stroke={C.accent} strokeWidth="1" />
          <Path d="M27 35h24M27 42h18M27 49h12" stroke={C.lineStrong} strokeWidth="2" strokeLinecap="round" />
          <Circle cx="71" cy="52" r="7" fill={C.mossSoft} stroke={C.moss} strokeWidth="1.2" />
          <Path
            d="M67.7 52l2.1 2.4 4.2-4.7"
            stroke={C.moss}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : null}

      {name === 'devices' ? (
        <>
          <Circle cx="81" cy="14" r="4" fill={C.mossSoft} />
          <Rect
            x="9"
            y="13"
            width="41"
            height="27"
            rx="5"
            fill={C.paperRaised}
            stroke={C.lineStrong}
            strokeWidth="1.4"
          />
          <Path d="M18 47h24" stroke={C.muted} strokeWidth="2.2" strokeLinecap="round" />
          <Path
            d="M7 49.5c0-1.6 1.2-2.7 2.7-2.7h40.6c1.5 0 2.7 1.1 2.7 2.7v1.2H7z"
            fill={C.paperQuiet}
            stroke={C.lineStrong}
            strokeWidth="1.2"
          />
          <Rect
            x="54"
            y="9"
            width="21"
            height="43"
            rx="5"
            fill={C.paperRaised}
            stroke={C.lineStrong}
            strokeWidth="1.4"
          />
          <Rect x="59" y="16" width="11" height="18" rx="2.5" fill={C.paperQuiet} />
          <Circle cx="64.5" cy="44" r="1.2" fill={C.lineStrong} />
          <Circle cx="82" cy="55" r="3" fill={C.accentSoft} />
        </>
      ) : null}

      {name === 'search' ? (
        <>
          <Circle cx="38" cy="29" r="17" fill={C.paperRaised} stroke={C.lineStrong} strokeWidth="1.5" />
          <Circle cx="38" cy="29" r="10" fill={C.paperQuiet} />
          <Circle cx="38" cy="29" r="3" fill={C.accentSoft} stroke={C.accent} strokeWidth="1.2" />
          <Path d="M51 42l16 13" stroke={C.muted} strokeWidth="4.2" strokeLinecap="round" />
          <Path d="M73 14v7M69.5 17.5h7" stroke={C.gold} strokeWidth="1.8" strokeLinecap="round" />
          <Circle cx="13" cy="52" r="2.5" fill={C.mossSoft} />
        </>
      ) : null}

      {name === 'folder' ? (
        <>
          <Circle cx="84" cy="14" r="4.5" fill={C.goldSoft} />
          <Rect
            x="35"
            y="8"
            width="31"
            height="38"
            rx="6"
            fill={C.paperRaised}
            stroke={C.lineStrong}
            strokeWidth="1.3"
          />
          <Path
            d="M8 22a5 5 0 0 1 5-5h17l6 7h45a5 5 0 0 1 5 5v23a5 5 0 0 1-5 5H13a5 5 0 0 1-5-5z"
            fill={C.goldSoft}
            stroke={C.lineStrong}
            strokeWidth="1.4"
          />
          <Path d="M32 41h22M32 47h14" stroke={C.lineStrong} strokeWidth="2" strokeLinecap="round" />
        </>
      ) : null}

      {name === 'link' ? (
        <>
          <Circle cx="80" cy="14" r="4.5" fill={C.goldSoft} />
          <Rect
            x="10"
            y="24"
            width="35"
            height="20"
            rx="10"
            fill={C.paperRaised}
            stroke={C.lineStrong}
            strokeWidth="1.5"
          />
          <Rect
            x="47"
            y="24"
            width="35"
            height="20"
            rx="10"
            fill={C.paperRaised}
            stroke={C.lineStrong}
            strokeWidth="1.5"
          />
          <Path d="M39 34h14" stroke={C.accent} strokeWidth="2" strokeLinecap="round" />
          <Circle cx="14" cy="55" r="2.5" fill={C.mossSoft} />
        </>
      ) : null}

      {name === 'inbox' ? (
        <>
          <Circle cx="81" cy="14" r="5" fill={C.goldSoft} />
          <Circle cx="13" cy="56" r="2.5" fill={C.mossSoft} />
          <Rect x="26" y="8" width="42" height="16" rx="5" fill={C.goldSoft} stroke={C.gold} strokeWidth="1.2" />
          <Path d="M35 15h24" stroke={C.gold} strokeWidth="2" strokeLinecap="round" />
          <Path
            d="M17 31h62l6 12v11a5 5 0 0 1-5 5H16a5 5 0 0 1-5-5V43z"
            fill={C.paperRaised}
            stroke={C.lineStrong}
            strokeWidth="1.4"
          />
          <Path d="M11 44h22l3 6h24l3-6h22" stroke={C.muted} strokeWidth="1.5" strokeLinejoin="round" />
          <Path d="M36 37h24" stroke={C.lineStrong} strokeWidth="2" strokeLinecap="round" />
        </>
      ) : null}
    </Svg>
  );
}

export default EmptyIllustration;
