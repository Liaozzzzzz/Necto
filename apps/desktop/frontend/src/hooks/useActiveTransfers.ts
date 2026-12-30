import { useEffect, useRef, useState } from "react";
import { desktop } from "../lib/bridge";
import { fileIsInFlight } from "../lib/content";
import type { FileHistoryItem } from "../lib/types";

/** The in-flight file transfers shown by the global bottom-right progress dock. */
export function useActiveTransfers(enabled: boolean): FileHistoryItem[] {
  const [items, setItems] = useState<FileHistoryItem[]>([]);
  const sequence = useRef(0);

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      return;
    }
    let stopped = false;
    const load = async () => {
      const current = ++sequence.current;
      try {
        const result = await desktop.getFileHistory({
          query: "",
          direction: "all",
          status: "all",
          time_range: "all",
          limit: 200,
          offset: 0,
        });
        if (!stopped && current === sequence.current) {
          setItems(result.items.filter(fileIsInFlight));
        }
      } catch {
        // The dock is a best-effort overlay; the content page owns explicit
        // transfer errors and retry controls.
      }
    };
    void load();
    const off = desktop.onTransferChanged(() => void load());
    return () => {
      stopped = true;
      off();
    };
  }, [enabled]);

  return items;
}
