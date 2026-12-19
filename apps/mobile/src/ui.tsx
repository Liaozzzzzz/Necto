import React, {type PropsWithChildren, type ReactNode} from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type {RuntimeSnapshot} from './runtime';
import {C} from './theme';

export const ui = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 10},
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  card: {
    backgroundColor: C.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: C.line,
    padding: 16,
    marginBottom: 14,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.4,
    color: C.muted,
    marginBottom: 4,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  body: {fontSize: 12, lineHeight: 18, color: C.muted, marginBottom: 8},
  footnote: {fontSize: 10, lineHeight: 15, color: C.faint, marginTop: 8},
  input: {
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: 12,
    backgroundColor: C.paperInput,
    color: C.ink,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
});

export function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

export function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function shortId(hex: string | null | undefined): string {
  return hex ? `${hex.slice(0, 8)}…` : '';
}

export function platformLabel(platform: number): string {
  switch (platform) {
    case 0:
      return 'Windows';
    case 1:
      return 'macOS';
    case 2:
      return 'Linux';
    case 3:
      return 'Android';
    case 4:
      return 'NAS';
    case 5:
      return 'Web';
    default:
      return '设备';
  }
}

export function formatClock(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`;
}

export function formatDateTime(ms: number): string {
  const date = new Date(ms);
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(
    2,
    '0',
  )}-${String(date.getDate()).padStart(2, '0')}`;
  return `${day} ${formatClock(ms)}`;
}

export function formatWhen(ms: number, now = Date.now()): string {
  const date = new Date(ms);
  const current = new Date(now);
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) return `今天 ${formatClock(ms)}`;
  if (date.getFullYear() === current.getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${formatClock(ms)}`;
  }
  return formatDateTime(ms);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function statusColor(phase: RuntimeSnapshot['phase']): string {
  if (phase === 'online') return C.accent;
  if (phase === 'connecting') return C.gold;
  if (phase === 'error' || phase === 'offline') return C.danger;
  return C.muted;
}

export function statusLabel(snapshot: RuntimeSnapshot): string {
  if (snapshot.revoked) return '已撤销';
  if (snapshot.phase === 'online')
    return `在线 · ${(snapshot.transport ?? 'wss').toUpperCase()}`;
  if (snapshot.phase === 'paused') return '已暂停';
  if (snapshot.phase === 'connecting') return '连接中';
  if (snapshot.phase === 'loading') return '启动中';
  if (snapshot.phase === 'unpaired') return '未配对';
  return '离线';
}

export function StatusBadge({snapshot}: {snapshot: RuntimeSnapshot}) {
  const color = snapshot.revoked ? C.danger : statusColor(snapshot.phase);
  return (
    <View
      style={[styles.badge, {borderColor: color}]}
      accessibilityLabel={`连接状态：${statusLabel(snapshot)}`}>
      <View style={[styles.dot, {backgroundColor: color}]} />
      <Text style={[styles.badgeText, {color}]}>{statusLabel(snapshot)}</Text>
    </View>
  );
}

export function Panel({
  children,
  style,
}: PropsWithChildren<{style?: StyleProp<ViewStyle>}>) {
  return <View style={[ui.card, style]}>{children}</View>;
}

export function PageHeading({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description?: string;
}) {
  return (
    <View style={styles.pageHeading}>
      <Text style={ui.eyebrow}>{eyebrow}</Text>
      <Text style={styles.pageTitle}>{title}</Text>
      {description ? (
        <Text style={styles.pageDescription}>{description}</Text>
      ) : null}
    </View>
  );
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  label,
  onPress,
  variant = 'secondary',
  disabled = false,
  compact = false,
  style,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const isDisabled = disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{disabled: isDisabled}}
      disabled={isDisabled}
      onPress={onPress}
      style={({pressed}) => [
        styles.button,
        styles[`button_${variant}`],
        compact && styles.buttonCompact,
        isDisabled && styles.buttonDisabled,
        pressed && !isDisabled && styles.buttonPressed,
        style,
      ]}>
      <Text
        style={[
          styles.buttonText,
          styles[`buttonText_${variant}`],
          compact && styles.buttonTextCompact,
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ErrorBanner({
  message,
  style,
}: {
  message: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.errorBanner, style]} accessibilityRole="alert">
      <Text style={styles.errorMark}>!</Text>
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

export function EmptyState({
  glyph,
  title,
  description,
  action,
}: {
  glyph: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <View style={styles.emptyState}>
      <View style={styles.emptyGlyph}>
        <Text style={styles.emptyGlyphText}>{glyph}</Text>
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDescription}>{description}</Text>
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </View>
  );
}

export function DirectionTag({outgoing}: {outgoing: boolean}) {
  return (
    <View style={[styles.tag, outgoing ? styles.tagOut : styles.tagIn]}>
      <Text style={[styles.tagText, {color: outgoing ? C.accent : C.gold}]}>
        {outgoing ? '发送' : '收到'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginLeft: 10,
  },
  badgeText: {fontSize: 11, fontWeight: '600'},
  dot: {width: 7, height: 7, borderRadius: 4, marginRight: 5},
  pageHeading: {marginBottom: 16},
  pageTitle: {
    fontSize: 27,
    lineHeight: 33,
    fontWeight: '800',
    color: C.ink,
    letterSpacing: -0.5,
  },
  pageDescription: {fontSize: 12, lineHeight: 19, color: C.muted, marginTop: 6},
  button: {
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 42,
  },
  button_primary: {backgroundColor: C.accent},
  button_secondary: {
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
  },
  button_ghost: {backgroundColor: 'transparent'},
  button_danger: {
    borderWidth: 1,
    borderColor: C.danger,
    backgroundColor: C.dangerSoft,
  },
  buttonCompact: {
    borderRadius: 9,
    paddingVertical: 6,
    paddingHorizontal: 10,
    minHeight: 30,
  },
  buttonDisabled: {opacity: 0.45},
  buttonPressed: {opacity: 0.75},
  buttonText: {fontWeight: '700', fontSize: 12},
  buttonText_primary: {color: C.white},
  buttonText_secondary: {color: C.ink},
  buttonText_ghost: {color: C.accent},
  buttonText_danger: {color: C.danger},
  buttonTextCompact: {fontSize: 11},
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: C.dangerSoft,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  errorMark: {
    color: C.danger,
    fontWeight: '800',
    fontSize: 12,
    marginRight: 7,
    marginTop: 1,
  },
  errorText: {flex: 1, color: C.danger, fontSize: 12, lineHeight: 17},
  emptyState: {
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 30,
  },
  emptyGlyph: {
    width: 48,
    height: 48,
    borderRadius: 15,
    backgroundColor: C.bg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 13,
  },
  emptyGlyphText: {fontSize: 22, color: C.muted},
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
  },
  emptyDescription: {
    fontSize: 12,
    lineHeight: 18,
    color: C.muted,
    textAlign: 'center',
    marginTop: 5,
  },
  emptyAction: {marginTop: 14},
  tag: {
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    alignSelf: 'flex-start',
  },
  tagOut: {backgroundColor: C.accentSoft},
  tagIn: {backgroundColor: C.goldSoft},
  tagText: {fontSize: 10, fontWeight: '700'},
});
