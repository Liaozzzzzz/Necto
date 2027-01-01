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
import {C} from '@/constants/theme';
import {Icon} from '../icons';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export type ToastTone = 'success' | 'danger' | 'info';

export interface ToastMessage {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastContextValue {
  toast: ToastMessage | null;
  showToast: (message: string, tone?: ToastTone) => void;
  dismissToast: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);
const TOAST_DURATION_MS = 4200;
const NOOP_TOAST: ToastContextValue = {
  toast: null,
  showToast: () => undefined,
  dismissToast: () => undefined,
};

/**
 * App-wide transient feedback. Wrap a screen once, then any descendant can
 * call useToast() instead of rendering its own inline notice/error block.
 */
export function ToastProvider({children}: PropsWithChildren) {
  const [toast, setToast] = useState<ToastMessage | null>(null);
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
    (message: string, tone: ToastTone = 'success') => {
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
    <ToastContext.Provider value={value}>
      <View style={styles.providerRoot}>
        {children}
        {toast ? <AppToast toast={toast} onDismiss={dismissToast} /> : null}
      </View>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  // Components rendered in isolation (stories, tests) still work; wrap the
  // screen in ToastProvider to actually show the toast.
  return useContext(ToastContext) ?? NOOP_TOAST;
}

function AppToast({
  toast,
  onDismiss,
}: {
  toast: ToastMessage;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const success = toast.tone === 'success';
  const info = toast.tone === 'info';
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[
        styles.toast,
        success ? styles.toastSuccess : info ? styles.toastInfo : styles.toastDanger,
      ]}>
      <View style={styles.toastMark}>
        <Icon
          name={success ? 'check' : info ? 'info' : 'alert'}
          size={16}
          color={success ? C.success : info ? C.gold : C.danger}
          strokeWidth={success ? 2.4 : 1.8}
        />
      </View>
      <Text
        style={[
          styles.toastMessage,
          success ? styles.toastMessageSuccess : info ? styles.toastMessageInfo : styles.toastMessageDanger,
        ]}>
        {toast.message}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('components:toast.index.dismiss')}
        onPress={onDismiss}
        hitSlop={8}
        style={styles.toastClose}>
        <Icon
          name="close"
          size={16}
          color={success ? C.card : info ? C.gold : C.danger}
          strokeWidth={2}
        />
      </Pressable>
    </View>
  );
}
