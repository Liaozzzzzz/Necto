import React, {
  createContext,
  useContext,
  useState,
  type PropsWithChildren,
} from 'react';
import type {HistorySection} from '@/constants/tabs';
import type {RuntimeSnapshot} from '@/services/runtime';

interface ConnectedContextValue {
  snapshot: RuntimeSnapshot;
  historySection: HistorySection;
  setHistorySection: (section: HistorySection) => void;
}

const ConnectedContext = createContext<ConnectedContextValue | null>(null);

export function ConnectedProvider({
  snapshot,
  children,
}: PropsWithChildren<{snapshot: RuntimeSnapshot}>) {
  const [historySection, setHistorySection] =
    useState<HistorySection>('clipboard');

  return (
    <ConnectedContext.Provider
      value={{snapshot, historySection, setHistorySection}}>
      {children}
    </ConnectedContext.Provider>
  );
}

function useConnectedContext(): ConnectedContextValue {
  const value = useContext(ConnectedContext);
  if (!value) {
    throw new Error('useConnected must be used inside ConnectedProvider');
  }
  return value;
}

export function useConnectedSnapshot(): RuntimeSnapshot {
  return useConnectedContext().snapshot;
}

export function useHistorySection(): {
  section: HistorySection;
  setSection: (section: HistorySection) => void;
} {
  const {historySection, setHistorySection} = useConnectedContext();
  return {section: historySection, setSection: setHistorySection};
}
