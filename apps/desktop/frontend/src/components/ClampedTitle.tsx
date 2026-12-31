import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/cn";

const ONE_LINE_HEIGHT = 21;

/**
 * A one-line clamped title whose direction chip floats on the left. WebKit's
 * -webkit-line-clamp does not cooperate with that float, so the visible text
 * is trimmed to fit a single 21px line and gets an explicit ellipsis.
 */
export function ClampedTitle({
  text,
  prefix,
  className,
  textClassName,
}: {
  text: string;
  prefix?: ReactNode;
  className?: string;
  textClassName?: string;
}) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [shown, setShown] = useState(text);

  useLayoutEffect(() => {
    const host = hostRef.current;
    const el = textRef.current;
    if (!host || !el) return;

    const fit = () => {
      el.textContent = text;
      if (el.scrollHeight <= ONE_LINE_HEIGHT) {
        setShown(text);
        return;
      }
      const chars = Array.from(text);
      let low = 0;
      let high = chars.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        el.textContent = `${chars.slice(0, mid).join("")}…`;
        if (el.scrollHeight <= ONE_LINE_HEIGHT) low = mid;
        else high = mid - 1;
      }
      const trimmed = `${chars.slice(0, low).join("").trimEnd()}…`;
      el.textContent = trimmed;
      setShown(trimmed);
    };

    fit();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(host);
    return () => observer?.disconnect();
  }, [text]);

  return (
    <span ref={hostRef} className={cn("block", className)}>
      {prefix && <span className="float-left mr-1.5">{prefix}</span>}
      <span
        ref={textRef}
        className={cn("block break-words", textClassName)}
      >
        {shown}
      </span>
    </span>
  );
}
