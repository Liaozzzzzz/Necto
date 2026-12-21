import React, {createContext, type PropsWithChildren, useContext} from 'react';
import type {RuntimeSnapshot} from '@/services/runtime';

const ConnectedSnapshotContext = createContext<RuntimeSnapshot | null>(null);

export function ConnectedSnapshotProvider({
  snapshot,
  children,
}: PropsWithChildren<{snapshot: RuntimeSnapshot}>) {
  return (
    <ConnectedSnapshotContext.Provider value={snapshot}>
      {children}
    </ConnectedSnapshotContext.Provider>
  );
}

export function useConnectedSnapshot(): RuntimeSnapshot {
  const snapshot = useContext(ConnectedSnapshotContext);
  if (!snapshot) {
    throw new Error(
      'useConnectedSnapshot must be used inside ConnectedSnapshotProvider',
    );
  }
  return snapshot;
}
