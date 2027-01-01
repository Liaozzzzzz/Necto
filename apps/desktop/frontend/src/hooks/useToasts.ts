import { useCallback, useEffect, useState } from "react";
import type { MessageState } from "@/components/message";
import type { ToastTone } from "@/lib/types";

/** Single toast slot with the app-wide 4.2s auto-dismiss behaviour. */
export function useToasts() {
  const [toast, setToast] = useState<MessageState | null>(null);

  const showToast = useCallback((message: string, tone: ToastTone = "info") => {
    setToast({ id: Date.now() + Math.random(), message, tone });
  }, []);

  const hideToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return { toast, showToast, hideToast };
}
