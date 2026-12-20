import type { ComponentProps } from "react";
import type { HistorySection } from "../lib/types";
import { cn } from "../lib/cn";
import { buttonSecondary } from "../lib/ui";
import { Icon, type IconName } from "../components/Icon";
import { PageHeader } from "../components/PageHeader";
import { FileHistoryPage } from "./FileHistoryPage";
import { HistoryPage } from "./HistoryPage";

interface HistoryHubPageProps {
  section: HistorySection;
  onSectionChange: (section: HistorySection) => void;
  clipboard: ComponentProps<typeof HistoryPage>;
  files: ComponentProps<typeof FileHistoryPage>;
}

const sections: Array<{ key: HistorySection; label: string; icon: IconName; hint: string }> = [
  { key: "clipboard", label: "剪贴板历史", icon: "history", hint: "文字、图片与富文本" },
  { key: "files", label: "文件历史", icon: "files", hint: "文件投递与保存位置" },
];

export function HistoryHubPage({ section, onSectionChange, clipboard, files }: HistoryHubPageProps) {
  const clipboardView = section === "clipboard";
  const current = sections.find((item) => item.key === section) ?? sections[0];

  return (
    <div className="animate-fade-up">
      <PageHeader
        eyebrow="HISTORY · 历史"
        title={
          <>
            剪贴板与文件，<em className="not-italic text-vermilion">都在这里。</em>
          </>
        }
        description={
          clipboardView
            ? "保存本机采集和同步来的剪贴板历史（文本与富内容）。搜索、筛选、放回或删除，都可以在这里完成。置顶条目可用 Ctrl/⌘ + 1…9 快速放回。"
            : "这里只记录本机真实发生的文件投递：发送了什么、收到了什么、落在哪里，以及失败时对端返回的原因。"
        }
        actions={
          clipboardView ? (
            <button
              type="button"
              className={buttonSecondary}
              disabled={clipboard.busy === "capture"}
              onClick={clipboard.onCapture}
            >
              <Icon
                name={clipboard.busy === "capture" ? "spinner" : "copy"}
                size={15}
                className={clipboard.busy === "capture" ? "animate-spin" : ""}
              />
              读取当前剪贴板
            </button>
          ) : undefined
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div
          role="tablist"
          aria-label="历史类型"
          className="inline-flex items-center gap-1 rounded-2xl border border-line bg-paper-deep/55 p-1.5"
        >
          {sections.map((item) => {
            const active = item.key === section;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSectionChange(item.key)}
                className={cn(
                  "inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[12px] font-semibold transition",
                  active
                    ? "bg-pine-900 text-paper shadow-card"
                    : "text-muted hover:bg-paper-raised hover:text-ink",
                )}
              >
                <Icon name={item.icon} size={14} />
                {item.label}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-faint">{current.hint}</span>
      </div>

      <div role="tabpanel" aria-label={`${current.label}内容`}>
        {clipboardView ? (
          <HistoryPage {...clipboard} embedded />
        ) : (
          <FileHistoryPage {...files} embedded />
        )}
      </div>
    </div>
  );
}
