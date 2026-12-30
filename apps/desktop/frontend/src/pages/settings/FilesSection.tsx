import type { Dispatch, SetStateAction } from "react";
import { cn } from "../../lib/cn";
import type { DesktopSettings } from "../../lib/types";
import { buttonSecondary, eyebrow, inputClass, panel } from "../../lib/ui";
import { Icon } from "../../components/Icon";
import { NumberInput } from "../../components/NumberInput";
import { SettingRow } from "../../components/SettingRow";
import type { SettingsDraft } from "./draft";

import "../../i18n";
import { useTranslation } from "react-i18next";

/** 文件接收：并发数量与保存位置。 */
export function FilesSection({
  draft,
  setDraft,
  settings,
  canChooseDirectory,
  choosingDirectory,
  saving,
  onChooseDirectory,
}: {
  draft: SettingsDraft;
  setDraft: Dispatch<SetStateAction<SettingsDraft>>;
  settings: DesktopSettings;
  canChooseDirectory: boolean;
  choosingDirectory: boolean;
  saving: boolean;
  onChooseDirectory: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className={cn(panel, "p-6")}>
      <p className={eyebrow}>{t("pages-settings:files-section.files-file-receiving")}</p>
      <h2 className="mt-1.5 font-display text-[21px] font-semibold tracking-[-0.025em] text-ink">
        {t("pages-settings:files-section.file-receiving-save-location")}</h2>
      <div className="mt-4">
        <SettingRow
          title={t("pages-settings:files-section.files-received-at-once")}
          description={t("pages-settings:files-section.maximum-number-of-files-downloaded-at-a-time-files-over-the-limi")}
        >
          <NumberInput
            label={t("pages-settings:files-section.files-received-at-once")}
            value={draft.max_concurrent_incoming}
            min={0}
            max={32}
            onChange={(value) =>
              setDraft((current) => ({ ...current, max_concurrent_incoming: value }))
            }
          />
        </SettingRow>
        <div className="mt-4">
          <SettingRow
            title={t("pages-settings:files-section.outgoing-file-retry-count")}
            description={t("pages-settings:files-section.after-a-file-share-fails-it-retries-automatically-with-growing-intervals")}>
            <NumberInput
              label={t("pages-settings:files-section.outgoing-file-retry-count")}
              value={draft.file_retry_count}
              min={0}
              max={20}
              onChange={(value) =>
                setDraft((current) => ({ ...current, file_retry_count: value }))
              }
            />
          </SettingRow>
        </div>
      </div>
      <div className="mt-4 border-b border-line/60 pb-5">
        <label htmlFor="download-dir" className="text-[13px] font-medium text-ink-soft">
          {t("pages-settings:files-section.save-received-files-to")}</label>
        <p className="mt-1 max-w-[620px] text-[12px] leading-relaxed text-muted">
          {t("pages-settings:files-section.uses-the-system-downloads-folder-by-default-already-received-fil")}</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            id="download-dir"
            type="text"
            aria-label={t("pages-settings:files-section.save-received-files-to")}
            value={draft.download_dir}
            onChange={(event) =>
              setDraft((current) => ({ ...current, download_dir: event.target.value }))
            }
            className={cn(inputClass, "min-w-0 flex-1 font-mono text-[11.5px]")}
            spellCheck={false}
            autoComplete="off"
          />
          {canChooseDirectory && (
            <button
              type="button"
              className={buttonSecondary}
              disabled={choosingDirectory || saving}
              onClick={onChooseDirectory}
            >
              <Icon
                name={choosingDirectory ? "spinner" : "folder"}
                size={14}
                className={choosingDirectory ? "animate-spin" : ""}
              />
              {choosingDirectory ? t("pages-settings:files-section.choosing") : t("pages-settings:files-section.choose-folder")}
            </button>
          )}
        </div>
        {draft.download_dir !== settings.default_download_dir && (
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] font-medium text-muted transition hover:text-vermilion-dark"
            onClick={() =>
              setDraft((current) => ({
                ...current,
                download_dir: settings.default_download_dir,
              }))
            }
          >
            <Icon name="refresh" size={12} />
            {t("pages-settings:files-section.restore-default-location")}</button>
        )}
      </div>
      <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-faint">
        <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
        {t("pages-settings:files-section.file-contents-are-always-transferred-end-to-end-encrypted-this-l")}</p>
    </section>
  );
}
