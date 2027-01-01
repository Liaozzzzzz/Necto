import type { SVGProps } from 'react';

export type EmptyIllustrationName = 'inbox' | 'content' | 'devices' | 'search' | 'folder' | 'link';

const STROKE = 'var(--n-line-strong)';
const SOFT_STROKE = 'var(--n-ink-soft)';
const RAISED = 'var(--n-paper-raised)';
const QUIET = 'var(--n-paper-deep)';
const ACCENT = 'var(--n-vermilion)';
const ACCENT_SOFT = 'var(--n-vermilion-soft)';
const MOSS = 'var(--n-moss)';
const MOSS_SOFT = 'var(--n-moss-soft)';
const GOLD = 'var(--n-gold)';
const GOLD_SOFT = 'var(--n-gold-soft)';

interface EmptyIllustrationProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: EmptyIllustrationName;
}

/**
 * Small, theme-aware empty-state vignettes. They use token variables so every
 * colour theme gets its matching paper, accent and moss palette.
 */
export function EmptyIllustration({ name, ...props }: EmptyIllustrationProps) {
  return (
    <svg viewBox="0 0 96 68" width={72} height={51} fill="none" aria-hidden="true" focusable="false" {...props}>
      {name === 'content' ? (
        <>
          <circle cx="83" cy="15" r="5" fill={GOLD_SOFT} />
          <rect x="43" y="10" width="34" height="43" rx="8" fill={QUIET} stroke={STROKE} strokeWidth="1.2" />
          <rect x="19" y="15" width="40" height="43" rx="7" fill={RAISED} stroke={STROKE} strokeWidth="1.4" />
          <rect x="27" y="23" width="17" height="5" rx="2.5" fill={ACCENT_SOFT} stroke={ACCENT} strokeWidth="1" />
          <path d="M27 35h24M27 42h18M27 49h12" stroke={STROKE} strokeWidth="2" strokeLinecap="round" />
          <circle cx="71" cy="52" r="7" fill={MOSS_SOFT} stroke={MOSS} strokeWidth="1.2" />
          <path
            d="M67.7 52l2.1 2.4 4.2-4.7"
            stroke={MOSS}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : null}

      {name === 'devices' ? (
        <>
          <circle cx="81" cy="14" r="4" fill={MOSS_SOFT} />
          <rect x="9" y="13" width="41" height="27" rx="5" fill={RAISED} stroke={STROKE} strokeWidth="1.4" />
          <path d="M18 47h24" stroke={SOFT_STROKE} strokeWidth="2.2" strokeLinecap="round" />
          <path
            d="M7 49.5c0-1.6 1.2-2.7 2.7-2.7h40.6c1.5 0 2.7 1.1 2.7 2.7v1.2H7z"
            fill={QUIET}
            stroke={STROKE}
            strokeWidth="1.2"
          />
          <rect x="54" y="9" width="21" height="43" rx="5" fill={RAISED} stroke={STROKE} strokeWidth="1.4" />
          <rect x="59" y="16" width="11" height="18" rx="2.5" fill={QUIET} />
          <circle cx="64.5" cy="44" r="1.2" fill={STROKE} />
          <circle cx="82" cy="55" r="3" fill={ACCENT_SOFT} />
        </>
      ) : null}

      {name === 'search' ? (
        <>
          <circle cx="38" cy="29" r="17" fill={RAISED} stroke={STROKE} strokeWidth="1.5" />
          <circle cx="38" cy="29" r="10" fill={QUIET} />
          <circle cx="38" cy="29" r="3" fill={ACCENT_SOFT} stroke={ACCENT} strokeWidth="1.2" />
          <path d="M51 42l16 13" stroke={SOFT_STROKE} strokeWidth="4.2" strokeLinecap="round" />
          <path d="M73 14v7M69.5 17.5h7" stroke={GOLD} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="13" cy="52" r="2.5" fill={MOSS_SOFT} />
        </>
      ) : null}

      {name === 'folder' ? (
        <>
          <circle cx="84" cy="14" r="4.5" fill={GOLD_SOFT} />
          <rect x="35" y="8" width="31" height="38" rx="6" fill={RAISED} stroke={STROKE} strokeWidth="1.3" />
          <path
            d="M8 22a5 5 0 0 1 5-5h17l6 7h45a5 5 0 0 1 5 5v23a5 5 0 0 1-5 5H13a5 5 0 0 1-5-5z"
            fill={GOLD_SOFT}
            stroke={STROKE}
            strokeWidth="1.4"
          />
          <path d="M32 41h22M32 47h14" stroke={STROKE} strokeWidth="2" strokeLinecap="round" />
        </>
      ) : null}

      {name === 'link' ? (
        <>
          <circle cx="80" cy="14" r="4.5" fill={GOLD_SOFT} />
          <rect x="10" y="24" width="35" height="20" rx="10" fill={RAISED} stroke={STROKE} strokeWidth="1.5" />
          <rect x="47" y="24" width="35" height="20" rx="10" fill={RAISED} stroke={STROKE} strokeWidth="1.5" />
          <path d="M39 34h14" stroke={ACCENT} strokeWidth="2" strokeLinecap="round" />
          <circle cx="14" cy="55" r="2.5" fill={MOSS_SOFT} />
        </>
      ) : null}

      {name === 'inbox' ? (
        <>
          <circle cx="81" cy="14" r="5" fill={GOLD_SOFT} />
          <circle cx="13" cy="56" r="2.5" fill={MOSS_SOFT} />
          <rect x="26" y="8" width="42" height="16" rx="5" fill={GOLD_SOFT} stroke={GOLD} strokeWidth="1.2" />
          <path d="M35 15h24" stroke={GOLD} strokeWidth="2" strokeLinecap="round" />
          <path
            d="M17 31h62l6 12v11a5 5 0 0 1-5 5H16a5 5 0 0 1-5-5V43z"
            fill={RAISED}
            stroke={STROKE}
            strokeWidth="1.4"
          />
          <path d="M11 44h22l3 6h24l3-6h22" stroke={SOFT_STROKE} strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M36 37h24" stroke={STROKE} strokeWidth="2" strokeLinecap="round" />
        </>
      ) : null}
    </svg>
  );
}

export default EmptyIllustration;
