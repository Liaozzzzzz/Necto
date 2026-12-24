export const CONTENT_TYPES = [
  { key: "text", label: "文本", mask: 1 << 0 },
  { key: "link", label: "链接", mask: 1 << 1 },
  { key: "html", label: "HTML", mask: 1 << 2 },
  { key: "rich_text", label: "富文本", mask: 1 << 3 },
  { key: "image", label: "图片", mask: 1 << 4 },
  { key: "file", label: "文件", mask: 1 << 5 },
  { key: "color", label: "颜色", mask: 1 << 6 },
] as const;

export const CONTENT_MASK_ALL = 0x7f;

export function maskAllows(mask: number, bit: number): boolean {
  return (mask & bit) !== 0;
}

export function contentLabels(mask: number): string {
  return CONTENT_TYPES.filter((item) => maskAllows(mask, item.mask)).map((item) => item.label).join("、");
}

const REASON_LABELS: Record<string, string> = {
  receive_disabled: "对方关闭了这类内容的接收",
  send_disabled: "本机关闭了这类内容的发送",
  catch_up_disabled: "接收方关闭了重连补齐",
  recipient_removed: "收件人已移出设备网络",
};

/** Localize the protocol's stable rejection tokens without leaking raw prose. */
export function rejectionReasonText(reason: string | undefined): string {
  if (!reason) return "";
  const [code, detail] = reason.split(":");
  if (code in REASON_LABELS) {
    const typeLabel = CONTENT_TYPES.find((item) => item.key === detail)?.label;
    return typeLabel ? `${REASON_LABELS[code]}「${typeLabel}」` : REASON_LABELS[code];
  }
  if (reason.startsWith("receiver rejected file offer")) {
    return "接收方拒绝了文件";
  }
  if (reason.includes("already") || reason.includes("duplicate")) return "这条内容之前已处理";
  return "";
}
