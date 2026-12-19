import { useEffect, useState } from "react";
import { desktop } from "../lib/bridge";
import { cn } from "../lib/cn";
import { Icon, type IconName } from "./Icon";

interface WindowTitleBarProps {
  platform?: string;
  trayAvailable?: boolean;
}

function WindowButton({
  label,
  icon,
  danger = false,
  onClick,
}: {
  label: string;
  icon: IconName;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "no-drag grid h-full w-[46px] place-items-center text-paper/60 outline-none transition-colors",
        danger
          ? "hover:bg-[#c94d3a] hover:text-white focus-visible:bg-[#c94d3a] focus-visible:text-white"
          : "hover:bg-paper/10 hover:text-paper focus-visible:bg-paper/10 focus-visible:text-paper",
      )}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

/**
 * Frameless Windows and hidden-inset macOS chrome. The strip itself is a Wails
 * drag region; only the explicit window buttons opt out.
 */
export function WindowTitleBar({ platform, trayAvailable = false }: WindowTitleBarProps) {
  const windows =
    platform?.toLowerCase() === "windows" ||
    (!platform && typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent));
  const mac = platform?.toLowerCase() === "darwin";
  const [maximised, setMaximised] = useState(false);

  useEffect(() => {
    if (!windows) return;
    let active = true;
    const sync = () => {
      void desktop.isWindowMaximised().then((value) => {
        if (active) setMaximised(value);
      });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      active = false;
      window.removeEventListener("resize", sync);
    };
  }, [windows]);

  function toggleMaximise() {
    desktop.toggleMaximiseWindow();
    if (windows) {
      window.setTimeout(() => {
        void desktop.isWindowMaximised().then(setMaximised);
      }, 80);
    }
  }

  return (
    <header
      data-testid="window-titlebar"
      className={cn(
        "drag-region relative z-[300] flex h-[38px] shrink-0 select-none items-center border-b border-paper/8 bg-pine-950 text-paper",
        mac && "pl-[78px]",
      )}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        toggleMaximise();
      }}
    >
      <div className="pointer-events-none flex min-w-0 items-center gap-2.5 pl-3.5">
        <svg viewBox="0 0 64 64" width="20" height="20" aria-hidden="true" className="shrink-0">
          <rect width="64" height="64" rx="18" fill="#244d3f" />
          <ellipse cx="23.5" cy="32" rx="11" ry="11" fill="none" stroke="#f4f0e7" strokeWidth="4.3" />
          <ellipse cx="40.5" cy="32" rx="11" ry="11" fill="none" stroke="#f4f0e7" strokeWidth="4.3" />
          <circle cx="32" cy="32" r="5" fill="#d65a3a" />
        </svg>
        <span className="font-display text-[14px] font-semibold tracking-[-0.02em] text-paper/90">
          Necto
        </span>
        <span className="hidden text-[9px] font-semibold tracking-[0.28em] text-gold/70 sm:inline">
          结绳
        </span>
      </div>

      {!windows && (
        <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 font-mono text-[9px] tracking-[0.12em] text-paper/25">
          TIE YOUR DEVICES INTO ONE KNOT
        </span>
      )}

      {windows && (
        <div className="ml-auto flex h-full items-stretch" aria-label="窗口控制">
          <WindowButton label="最小化窗口" icon="minimize" onClick={() => desktop.minimiseWindow()} />
          <WindowButton
            label={maximised ? "还原窗口" : "最大化窗口"}
            icon={maximised ? "restore" : "maximize"}
            onClick={toggleMaximise}
          />
          <WindowButton
            label="关闭窗口"
            icon="close"
            danger
            onClick={() => desktop.closeWindow(trayAvailable)}
          />
        </div>
      )}
    </header>
  );
}
