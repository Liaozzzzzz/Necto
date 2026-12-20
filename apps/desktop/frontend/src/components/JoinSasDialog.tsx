import { MessageDialog } from "./MessageDialog";

/**
 * In-app confirmation of the pairing SAS for the candidate (joining) device.
 * Both the unpaired ConnectionGate and the paired DevicesPage render it, so
 * no platform-dependent native message box is involved.
 */
export function JoinSasDialog({
  sas,
  busy,
  onAnswer,
}: {
  sas: string | null;
  busy: boolean;
  onAnswer: (accept: boolean) => void;
}) {
  return (
    <MessageDialog
      open={sas !== null}
      title="核对另一台设备上的验证码"
      description="这台电脑正在加入设备组。请确认手机的“安全验证码”与下方 6 位数字完全一致；不一致时请取消，以免连到错误的设备。"
      dismissible={false}
      confirmLabel="确认一致"
      cancelLabel="不一致，取消"
      busy={busy}
      onCancel={() => onAnswer(false)}
      onConfirm={() => onAnswer(true)}
    >
      {sas !== null && (
        <div className="mt-5 rounded-2xl border border-line bg-paper px-4 py-5 text-center">
          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-faint">6 位验证码</p>
          <p
            aria-label={`6 位验证码 ${sas}`}
            className="mt-2 pl-[0.26em] font-mono text-[36px] font-semibold leading-none tracking-[0.26em] text-vermilion"
          >
            {sas}
          </p>
        </div>
      )}
    </MessageDialog>
  );
}
