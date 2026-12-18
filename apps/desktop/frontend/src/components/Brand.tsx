interface BrandProps {
  size?: number;
}

export function Brand({ size = 38 }: BrandProps) {
  return (
    <span className="inline-flex items-center gap-3 text-paper">
      <svg
        className="shrink-0"
        viewBox="0 0 64 64"
        width={size}
        height={size}
        role="img"
        aria-label="Necto 结绳"
      >
        <rect width="64" height="64" rx="18" fill="#1a3e33" />
        <ellipse cx="23.5" cy="32" rx="11" ry="11" fill="none" stroke="#f4f0e7" strokeWidth="4.3" />
        <ellipse cx="40.5" cy="32" rx="11" ry="11" fill="none" stroke="#f4f0e7" strokeWidth="4.3" />
        <circle cx="32" cy="32" r="5" fill="#d65a3a" />
      </svg>
      <span className="flex flex-col leading-none">
        <span className="font-display text-[25px] font-bold tracking-[-0.035em]">Necto</span>
        <span className="mt-1.5 text-[10px] font-semibold tracking-[0.42em] text-gold">结绳</span>
      </span>
    </span>
  );
}
