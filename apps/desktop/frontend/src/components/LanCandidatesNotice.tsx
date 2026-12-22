import { cn } from "../lib/cn";
import { shortDeviceId } from "../lib/format";
import { Icon } from "./Icon";

interface LanCandidatesNoticeProps {
  candidates?: string[];
  className?: string;
}

/**
 * A pairing-page hint showing that LAN discovery is active. It intentionally
 * shows only device-id hints, never clipboard content or secrets; the actual
 * address stays inside the Go runtime until a pairing code is submitted.
 */
export function LanCandidatesNotice({ candidates = [], className }: LanCandidatesNoticeProps) {
  const list = candidates ?? [];
  const count = list.length;
  const shown = list.slice(0, 3);
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-start gap-3 rounded-2xl border px-4 py-3 text-[11.5px] leading-relaxed",
        count > 0 ? "border-moss/25 bg-moss-soft/45" : "border-line bg-paper-deep/35",
        className,
      )}
    >
      <span
        className={cn(
          "mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-paper",
          count > 0 ? "text-moss" : "text-muted",
        )}
      >
        <Icon name="devices" size={16} />
      </span>
      <div className="min-w-0 flex-1">
        {count > 0 ? (
          <>
            <p className="font-semibold text-ink-soft">局域网内发现 {count} 台 Necto 设备</p>
            <p className="mt-0.5 text-muted">
              粘贴其中一台生成的配对码，会优先通过局域网直连配对；服务器暂时离线也可以继续。
            </p>
            <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="已发现的局域网设备">
              {shown.map((deviceID) => (
                <li
                  key={deviceID}
                  title={deviceID}
                  className="rounded-full border border-moss/20 bg-paper/80 px-2 py-0.5 font-mono text-[10px] text-muted"
                >
                  {shortDeviceId(deviceID)}
                </li>
              ))}
              {count > shown.length && (
                <li className="px-1 py-0.5 text-[10px] text-faint">
                  还有 {count - shown.length} 台
                </li>
              )}
            </ul>
          </>
        ) : (
          <>
            <p className="font-semibold text-ink-soft">正在查找局域网内的 Necto 设备…</p>
            <p className="mt-0.5 text-muted">
              请确认已配对设备与这台电脑连接同一个 Wi-Fi 并已打开 Necto；即使服务器离线，也可以先通过局域网配对。
            </p>
          </>
        )}
      </div>
    </div>
  );
}
