import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import {Pressable, Text, View} from 'react-native';
import styles from './styles';

export type AppToastTone = 'success' | 'danger';

export interface AppToastMessage {
  id: number;
  tone: AppToastTone;
  message: string;
}

interface AppToastContextValue {
  toast: AppToastMessage | null;
  showToast: (message: string, tone?: AppToastTone) => void;
  dismissToast: () => void;
}

const AppToastContext = createContext<AppToastContextValue | null>(null);
const TOAST_DURATION_MS = 4200;
const NOOP_TOAST: AppToastContextValue = {
  toast: null,
  showToast: () => undefined,
  dismissToast: () => undefined,
};

/**
 * App-wide transient feedback. Wrap a screen once, then any descendant can
 * call useAppToast() instead of rendering its own inline notice/error block.
 */
export function AppToastProvider({children}: PropsWithChildren) {
  const [toast, setToast] = useState<AppToastMessage | null>(null);
  const nextId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearTimer();
    setToast(null);
  }, [clearTimer]);

  const showToast = useCallback(
    (message: string, tone: AppToastTone = 'success') => {
      clearTimer();
      const id = ++nextId.current;
      setToast({id, tone, message});
      timer.current = setTimeout(() => {
        timer.current = null;
        setToast(current => (current?.id === id ? null : current));
      }, TOAST_DURATION_MS);
    },
    [clearTimer],
  );

  useEffect(() => clearTimer, [clearTimer]);

  const value = useMemo(
    () => ({toast, showToast, dismissToast}),
    [toast, showToast, dismissToast],
  );

  return (
    <AppToastContext.Provider value={value}>
      <View style={styles.providerRoot}>
        {children}
        {toast ? <AppToast toast={toast} onDismiss={dismissToast} /> : null}
      </View>
    </AppToastContext.Provider>
  );
}

export function useAppToast(): AppToastContextValue {
  // Components rendered in isolation (stories, tests) still work; wrap the
  // screen in AppToastProvider to actually show the toast.
  return useContext(AppToastContext) ?? NOOP_TOAST;
}

function AppToast({
  toast,
  onDismiss,
}: {
  toast: AppToastMessage;
  onDismiss: () => void;
}) {
  const success = toast.tone === 'success';
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[
        styles.toast,
        success ? styles.toastSuccess : styles.toastDanger,
      ]}>
      <Text
        style={[
          styles.toastMark,
          success ? styles.toastMarkSuccess : styles.toastMarkDanger,
        ]}>
        {success ? '✓' : '!'}
      </Text>
      <Text
        style={[
          styles.toastMessage,
          success ? styles.toastMessageSuccess : styles.toastMessageDanger,
        ]}>
        {toast.message}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭提示"
        onPress={onDismiss}
        hitSlop={8}
        style={styles.toastClose}>
        <Text
          style={[
            styles.toastCloseText,
            success
              ? styles.toastCloseTextSuccess
              : styles.toastCloseTextDanger,
          ]}>
          ×
        </Text>
      </Pressable>
    </View>
  );
}
