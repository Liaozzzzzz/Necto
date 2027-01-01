import { Icon } from "@/components/icon";
import type { ToastTone } from "@/lib/types";

import "@/i18n";
import { useTranslation } from "react-i18next";

export interface MessageState {
  id: number;
  message: string;
  tone: ToastTone;
}

interface MessageProps {
  toast: MessageState | null;
  onClose: () => void;
}

const toneClasses: Record<ToastTone, string> = {
  success: "border-pine-700/25 bg-pine-900 text-paper",
  info: "border-line-strong bg-paper-raised text-ink",
  danger: "border-danger/20 bg-danger-soft text-danger",
};

export function Message({ toast, onClose }: MessageProps) {
  const { t } = useTranslation();
  if (!toast) return null;
  const dark = toast.tone === "success";
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-6 right-7 z-[70] flex max-w-[390px] animate-fade-up items-start gap-2.5 rounded-2xl border px-4 py-3 text-body font-medium shadow-float ${toneClasses[toast.tone]}`}
    >
      <span className={dark ? "mt-0.5 text-moss-soft" : "mt-0.5"}>
        <Icon name={toast.tone === "danger" ? "alert" : "check"} size={16} />
      </span>
      <span className="leading-relaxed">{toast.message}</span>
      <button
        type="button"
        aria-label={t("components:toast.dismiss-notification")}
        onClick={onClose}
        className={`ml-1 mt-0.5 rounded-md p-0.5 transition ${dark ? "text-paper/50 hover:text-paper" : "text-current/50 hover:text-current"}`}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}
