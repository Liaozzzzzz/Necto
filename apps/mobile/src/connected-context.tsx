import React, {
  createContext,
  useContext,
  useState,
  type PropsWithChildren,
} from 'react';
import type {RuntimeSnapshot} from '@/services/runtime';

interface ConnectedContextValue {
  snapshot: RuntimeSnapshot;
  sendDraft: string;
  setSendDraft: (draft: string) => void;
}

const ConnectedContext = createContext<ConnectedContextValue | null>(null);

export function ConnectedProvider({
  snapshot,
  children,
}: PropsWithChildren<{snapshot: RuntimeSnapshot}>) {
  const [sendDraft, setSendDraft] = useState('');

  return (
    <ConnectedContext.Provider value={{snapshot, sendDraft, setSendDraft}}>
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

export function useSendDraft(): {
  draft: string;
  setDraft: (draft: string) => void;
} {
  const {sendDraft, setSendDraft} = useConnectedContext();
  return {draft: sendDraft, setDraft: setSendDraft};
}
