import type { ReactNode } from 'react';
import { badgeClass, type Tone } from '@/styles/ui';

export function StatusBadge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={badgeClass(tone)}>
      <span className="size-[5px] rounded-full bg-current" aria-hidden="true" />
      {children}
    </span>
  );
}
