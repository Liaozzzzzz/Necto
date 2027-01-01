/* eslint-disable jsx-a11y/no-static-element-interactions -- the modal backdrop click closes the dialog; the dialog itself is keyboard-accessible. */
import { useEffect, useId } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/icon';
import { buttonPrimary, buttonQuiet } from '@/styles/ui';

export interface ConfirmSasPrompt {
  sas: string;
  inviterName?: string;
}

/** In-app replacement for the browser window.confirm used by admin pairing. */
export function ConfirmSasDialog({
  prompt,
  onAnswer,
}: {
  prompt: ConfirmSasPrompt | null;
  onAnswer: (accept: boolean) => void;
}) {
  const titleId = useId();
  useEffect(() => {
    if (!prompt) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onAnswer(false);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [prompt, onAnswer]);
  useEffect(() => {
    if (!prompt) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [prompt]);

  if (!prompt) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center overflow-y-auto bg-pine-950/55 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onAnswer(false);
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-[410px] rounded-[22px] border border-line bg-paper-raised p-6 shadow-[0_24px_80px_rgb(23_37_31/0.28)]"
      >
        <p className="mb-2 font-mono text-caption font-semibold uppercase tracking-[0.15em] text-vermilion">
          SECURITY · 安全验证
        </p>
        <h2 id={titleId} className="font-display text-heading font-semibold tracking-[-0.025em] text-ink">
          核对另一台设备上的验证码
        </h2>
        <p className="mt-2 text-xs leading-[1.8] text-muted">
          {prompt.inviterName?.trim()
            ? `加入「${prompt.inviterName.trim()}」的设备网络。请确认另一台设备上显示的 6 位验证码与下方完全一致；不一致时请取消。`
            : '这个浏览器正在加入设备网络。请确认另一台设备上显示的 6 位验证码与下方完全一致；不一致时请取消。'}
        </p>
        <div className="mt-4 rounded-2xl border border-line bg-paper px-4 py-5 text-center">
          <p className="text-caption font-semibold uppercase tracking-[0.2em] text-faint">6 位验证码</p>
          <p
            aria-label={`6 位验证码 ${prompt.sas}`}
            className="mt-2 font-mono text-hero font-semibold leading-none tracking-[0.26em] text-vermilion"
          >
            {prompt.sas}
          </p>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={buttonQuiet} onClick={() => onAnswer(false)}>
            <Icon name="close" size={14} />
            不一致，取消
          </button>
          <button type="button" className={buttonPrimary} onClick={() => onAnswer(true)}>
            <Icon name="check" size={14} />
            确认一致
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
