import {useEffect, useSyncExternalStore} from 'react';
import {AppState} from 'react-native';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import type {RuntimeSnapshot} from '@/services/runtime';

export default function useNectoRuntime(): RuntimeSnapshot {
  const snapshot = useSyncExternalStore(
    runtime.subscribe,
    runtime.getSnapshot,
    runtime.getSnapshot,
  );
  useEffect(() => {
    void runtime.init();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') runtime.onAppBecameActive();
    });
    const timer = setInterval(() => {
      void runtime.drainPendingShares();
      void runtime.drainPendingNotifications();
    }, 1500);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, []);
  return snapshot;
}
