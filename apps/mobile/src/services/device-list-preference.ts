import {useEffect, useSyncExternalStore} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'necto.hideOffline.mobile';

let hideOffline = false;
let loaded = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): boolean {
  return hideOffline;
}

/** Read the persisted device-list display preference once. */
export async function loadHideOfflinePreference(): Promise<boolean> {
  if (loaded) return hideOffline;
  try {
    hideOffline = (await AsyncStorage.getItem(STORAGE_KEY)) === '1';
  } catch {
    hideOffline = false;
  }
  loaded = true;
  emit();
  return hideOffline;
}

/** Shared by the settings switch and the devices list, so both stay in sync. */
export async function setHideOfflinePreference(next: boolean): Promise<void> {
  hideOffline = next;
  loaded = true;
  emit();
  try {
    await AsyncStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // The preference still applies for this session if storage is unavailable.
  }
}

/**
 * Device-list display preference — moved out of the devices page into
 * Settings → Sync & LAN. A tiny external store keeps the tab list and the
 * settings switch consistent without extra context wiring.
 */
export function useHideOfflinePreference(): [
  boolean,
  (next: boolean) => void,
] {
  useEffect(() => {
    void loadHideOfflinePreference();
  }, []);
  const value = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return [value, (next: boolean) => void setHideOfflinePreference(next)];
}
