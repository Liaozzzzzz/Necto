import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'overview'
  | 'history'
  | 'devices'
  | 'settings'
  | 'pause'
  | 'play'
  | 'pin'
  | 'pinFilled'
  | 'trash'
  | 'copy'
  | 'search'
  | 'refresh'
  | 'close'
  | 'check'
  | 'alert'
  | 'arrowRight'
  | 'arrowUp'
  | 'clock'
  | 'shield'
  | 'monitor'
  | 'laptop'
  | 'phone'
  | 'terminal'
  | 'database'
  | 'spark'
  | 'qr'
  | 'chevronRight'
  | 'chevronDown'
  | 'plus'
  | 'minus'
  | 'folder'
  | 'file'
  | 'files'
  | 'download'
  | 'upload'
  | 'sync'
  | 'minimize'
  | 'maximize'
  | 'restore'
  | 'send'
  | 'spinner'
  | 'palette'
  | 'globe'
  | 'text'
  | 'link'
  | 'html'
  | 'rich-text'
  | 'image'
  | 'color'
  | 'info'
  | 'more'
  | 'inbox';

const paths: Record<IconName, ReactNode> = {
  overview: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  history: (
    <>
      <rect x="8" y="8" width="12" height="13" rx="2.2" />
      <path d="M16 8V5a2 2 0 0 0-2-2H5.8a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H8" />
      <path d="M11.5 12h5M11.5 15.5h5" />
    </>
  ),
  devices: (
    <>
      <rect x="2.5" y="4" width="13" height="10" rx="2" />
      <path d="M7 19h4M9 14v5" />
      <rect x="15.5" y="10" width="6" height="10" rx="1.6" />
      <path d="M18 17.5h.01" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 0 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 0 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 0 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 0 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </>
  ),
  pause: (
    <>
      <rect x="6.5" y="4.5" width="3.5" height="15" rx="1.2" fill="currentColor" stroke="none" />
      <rect x="14" y="4.5" width="3.5" height="15" rx="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  play: <path d="M7 4.5v15l12-7.5-12-7.5Z" fill="currentColor" stroke="none" />,
  pin: (
    <>
      <path d="m9 4 6 0-.8 5 3.3 3.5H6.5L9.8 9 9 4Z" />
      <path d="M12 12.5V20" />
    </>
  ),
  pinFilled: (
    <>
      <path d="m9 4 6 0-.8 5 3.3 3.5H6.5L9.8 9 9 4Z" fill="currentColor" />
      <path d="M12 12.5V20" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 13h9.4l.8-13" />
      <path d="M10 11v5.5M14 11v5.5" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="13" rx="2" />
      <path d="M16 8V5a2 2 0 0 0-2-2H5.8a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H8" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 7v5h-5" />
      <path d="M4 17v-5h5" />
      <path d="M6.1 8.2A7.5 7.5 0 0 1 19.3 10M17.9 15.8A7.5 7.5 0 0 1 4.7 14" />
    </>
  ),
  close: <path d="m6 6 12 12M18 6 6 18" />,
  check: <path d="m4.5 12.5 5 5L20 6.5" />,
  alert: (
    <>
      <path d="M12 3.5 2.8 19.5h18.4L12 3.5Z" />
      <path d="M12 9.5v4.5M12 17h.01" />
    </>
  ),
  arrowRight: <path d="M4 12h16m-6-6 6 6-6 6" />,
  arrowUp: <path d="M12 20V4m-6 6 6-6 6 6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.4 2" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.5 3 7.6 7.5 9.5 4.5-1.9 7.5-5 7.5-9.5V6L12 3Z" />
      <path d="m8.8 12.1 2.2 2.2 4.4-4.5" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  laptop: (
    <>
      <rect x="4" y="5" width="16" height="10.5" rx="1.6" />
      <path d="M2 19h20l-1.6-2.5H3.6z" />
    </>
  ),
  phone: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
      <path d="M10.5 18.5h3" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9l3 3-3 3M12 15h5" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="8" ry="3" />
      <path d="M4 5.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
      <path d="M4 11.5v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
    </>
  ),
  spark: (
    <>
      <path d="m12 3 1.7 5.2L19 10l-5.3 1.8L12 17l-1.7-5.2L5 10l5.3-1.8L12 3Z" />
      <path d="m19 16 .7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z" />
    </>
  ),
  qr: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.4" />
      <rect x="14" y="3" width="7" height="7" rx="1.4" />
      <rect x="3" y="14" width="7" height="7" rx="1.4" />
      <path d="M14 14h3v3h-3zM20 14v3M14 20h2M19 19h2v2M6 6h1M15 6h2M6 15h2" />
    </>
  ),
  chevronRight: <path d="m9 5 7 7-7 7" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  folder: (
    <>
      <path d="M3 7.5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7.5Z" />
      <path d="M3 10h18" />
    </>
  ),
  file: (
    <>
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v5h4" />
      <path d="M9 13h6M9 17h4" />
    </>
  ),
  files: (
    <>
      <path d="M8 3h6l5 5v10H8V3Z" />
      <path d="M14 3v5h5" />
      <path d="M5 7v14h11" />
    </>
  ),
  download: (
    <>
      <path d="M12 3v12M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4 20h16" />
    </>
  ),
  upload: (
    <>
      <path d="M12 16V4M7.5 8.5 12 4l4.5 4.5" />
      <path d="M4 20h16" />
    </>
  ),
  sync: <path d="M20 11a8 8 0 0 0-14.9-4M4 4v4h4M4 13a8 8 0 0 0 14.9 4M20 20v-4h-4" />,
  minimize: <path d="M5 12h14" />,
  maximize: <rect x="5" y="5" width="14" height="14" rx="1.5" />,
  restore: (
    <>
      <rect x="4" y="8" width="12" height="12" rx="1.5" />
      <path d="M8 8V4h12v12h-4" />
    </>
  ),
  send: (
    <>
      <path d="M3.5 11.5 20.5 3.5l-6 17-3.2-7.3-7.8-1.7Z" />
      <path d="m11.3 13.2 4.2-4.3" />
    </>
  ),
  spinner: <path d="M21 12a9 9 0 1 1-6.2-8.6" />,
  palette: (
    <>
      <path d="M12 3a9 9 0 1 0 0 18c1.4 0 2.2-.9 2.2-1.9 0-1.6-1.4-2-1.4-3.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4-4-7-9-7Z" />
      <circle cx="7.7" cy="11.3" r="1" fill="currentColor" stroke="none" />
      <circle cx="10.2" cy="7.6" r="1" fill="currentColor" stroke="none" />
      <circle cx="14.6" cy="7.4" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  text: <path d="M5 6h14M12 6v12" />,
  link: (
    <path d="M10.2 13.8l3.6-3.6M9 11.5l-1.9 1.9a3.2 3.2 0 104.5 4.5l1.9-1.9M15 12.5l1.9-1.9a3.2 3.2 0 00-4.5-4.5l-1.9 1.9" />
  ),
  html: <path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6.5l-3 11" />,
  'rich-text': <path d="M5 7h14M5 12h10M5 17h13" />,
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="8.5" cy="9" r="1.3" fill="currentColor" stroke="none" />
      <path d="M4.5 17l4.8-4.4 3.2 2.8 2.4-2.1 4.6 4" />
    </>
  ),
  color: <path d="M12 3.5s5.5 6 5.5 10a5.5 5.5 0 11-11 0c0-4 5.5-10 5.5-10z" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  inbox: (
    <>
      <path d="M4 13l2.5-7h11L20 13v6H4z" />
      <path d="M4 13h5l1.5 2.5h3L15 13h5" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="19" cy="12" r="1.2" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.5 12h17M12 3c2.6 2.4 4 5.5 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.5-4-9s1.4-6.6 4-9Z" />
    </>
  ),
};

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 20, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}
