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
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {C} from '../theme';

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

const styles = StyleSheet.create({
  providerRoot: {flex: 1},
  toast: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 80,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    elevation: 14,
    shadowColor: C.ink,
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 4},
  },
  toastSuccess: {backgroundColor: C.ink, borderColor: C.ink},
  toastDanger: {backgroundColor: C.dangerSoft, borderColor: C.danger},
  toastMark: {fontSize: 15, lineHeight: 19, fontWeight: '800'},
  toastMarkSuccess: {color: '#a8d5b9'},
  toastMarkDanger: {color: C.danger},
  toastMessage: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '600',
  },
  toastMessageSuccess: {color: C.card},
  toastMessageDanger: {color: C.danger},
  toastClose: {paddingHorizontal: 4, paddingVertical: 1},
  toastCloseText: {fontSize: 18, lineHeight: 18, fontWeight: '600'},
  toastCloseTextSuccess: {color: C.card},
  toastCloseTextDanger: {color: C.danger},
});
