import { cn } from "../lib/cn";

interface BrandProps {
  compact?: boolean;
  inverted?: boolean;
  size?: number;
  wordmarkClassName?: string;
}

export function Brand({
  compact = false,
  inverted = false,
  size = 40,
  wordmarkClassName,
}: BrandProps) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", inverted ? "text-paper" : "text-pine-900")}>
      <svg
        className="shrink-0 drop-shadow-lg"
        viewBox="0 0 64 64"
        width={size}
        height={size}
        role="img"
        aria-label="Necto 结绳"
      >
        <rect width="64" height="64" rx="18" fill="currentColor" />
        <path
          d="M20 22c11-7 23 2 22 12-1 11-13 16-24 10-10-6-9-17 2-22zm24 20c-11 7-23-2-22-12 1-11 13-16 24-10 10 6 9 17-2 22z"
          fill="none"
          stroke={inverted ? "#122d25" : "#f4f0e7"}
          strokeWidth="4"
          strokeLinecap="round"
        />
        <circle cx="32" cy="32" r="4.5" fill="#d65a3a" />
      </svg>
      {!compact && (
        <span className={cn("flex flex-col leading-none", wordmarkClassName)}>
          <span className="font-display text-display font-bold tracking-[-0.035em]">Necto</span>
          <span className="mt-1.5 text-caption font-medium tracking-[0.34em] text-gold">结绳</span>
        </span>
      )}
    </span>
  );
}
