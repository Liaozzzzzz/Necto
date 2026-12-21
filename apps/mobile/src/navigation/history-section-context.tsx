import React, {createContext, type PropsWithChildren, useContext} from 'react';
import type {HistorySection} from '@/constants/tabs';

interface HistorySectionContextValue {
  section: HistorySection;
  setSection: (section: HistorySection) => void;
}

const HistorySectionContext = createContext<HistorySectionContextValue | null>(
  null,
);

export function HistorySectionProvider({
  section,
  setSection,
  children,
}: PropsWithChildren<HistorySectionContextValue>) {
  return (
    <HistorySectionContext.Provider value={{section, setSection}}>
      {children}
    </HistorySectionContext.Provider>
  );
}

export function useHistorySection(): HistorySectionContextValue {
  const value = useContext(HistorySectionContext);
  if (!value) {
    throw new Error(
      'useHistorySection must be used inside HistorySectionProvider',
    );
  }
  return value;
}
