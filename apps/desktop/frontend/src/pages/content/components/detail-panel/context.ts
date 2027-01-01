import { createContext, useContext } from "react";
import type { DetailPanelData } from "./index";

/**
 * Detail data + operations assembled by the content page. The detail never
 * receives callbacks as JSX props — `DetailPanel` consumes this context via
 * its selected target instead.
 */
export const DetailPanelContext = createContext<DetailPanelData | null>(null);

export function useDetailPanelContext(): DetailPanelData | null {
  return useContext(DetailPanelContext);
}
