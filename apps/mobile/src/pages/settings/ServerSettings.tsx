import React, { useEffect, useRef, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import { nectoNative } from '@/services/native';
import { Button, ConfirmDialog, Alert, Card, SasDialog, Select, StatusBadge, useToast } from '@/components';
import { C } from '@/constants/theme';
import { errorText, shortId } from '@/utils';
import { ui } from '@/styles/common.styles';
import { PairingCard } from '@/pages/onboarding';
import { SettingsSectionShell } from '@/pages/settings/components/settings-section-shell';
import styles from './ServerSettings.styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

const RECONNECT_PAUSE_OPTIONS = [
  { value: 5, label: 'pages-settings:server-settings.n-5-minutes' },
  { value: 15, label: 'pages-settings:server-settings.n-15-minutes' },
  { value: 30, label: 'pages-settings:server-settings.n-30-minutes' },
  { value: 60, label: 'pages-settings:server-settings.n-1-hour' },
  { value: 240, label: 'pages-settings:server-settings.n-4-hours' },
  { value: 1440, label: 'pages-settings:server-settings.n-24-hours' },
];

/**
 * The one place for server access: joining, status, invitations, reconnect
 * policy and leaving the server network. LAN pairing stays on the device tab.
 */
export function ServerSection({
  snapshot,
  onBack,
  backLabel,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
  backLabel?: string;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeaveShared, setConfirmLeaveShared] = useState(false);
  const [leaveSharedBusy, setLeaveSharedBusy] = useState(false);
  const [reconnectBusy, setReconnectBusy] = useState<'pause' | 'resume' | null>(null);
  const [pauseMinutes, setPauseMinutes] = useState(60);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const hasSharedAccess = snapshot.paired && snapshot.localOnly !== true;
  const reconnectPausedUntil = snapshot.reconnectPausedUntilMs ?? 0;
  const reconnectPaused = reconnectPausedUntil > clockMs;

  useEffect(() => {
    if (reconnectPausedUntil <= clockMs) return;
    const timer = setInterval(() => setClockMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [reconnectPausedUntil, clockMs]);

  const reconnect = async () => {
    if (reconnecting || snapshot.phase === 'paused') return;
    setReconnecting(true);
    setError(null);
    try {
      await runtime.reconnectNow();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setReconnecting(false);
    }
  };

  const leaveSharedGroup = async () => {
    if (leaveSharedBusy) return;
    setLeaveSharedBusy(true);
    try {
      await runtime.leaveSharedGroup();
      setConfirmLeaveShared(false);
      showToast(
        t('pages-settings:server-settings.left-the-server-device-network-lan-direct-connections-are-unaffe'),
        'success',
      );
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setLeaveSharedBusy(false);
    }
  };

  const pauseReconnect = async (minutes: number) => {
    if (reconnectBusy) return;
    setReconnectBusy('pause');
    try {
      await runtime.pauseReconnect(minutes);
      showToast(
        t('pages-settings:server-settings.auto-reconnect-paused-for', {
          0:
            minutes >= 60
              ? t('pages-settings:server-settings.hours', { count: minutes / 60, 0: minutes / 60 })
              : t('pages-settings:server-settings.minutes', { count: minutes, 0: minutes }),
        }),
      );
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setReconnectBusy(null);
    }
  };

  const resumeReconnect = async () => {
    if (reconnectBusy) return;
    setReconnectBusy('resume');
    try {
      await runtime.resumeReconnect();
      showToast(t('pages-settings:server-settings.auto-reconnect-resumed'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setReconnectBusy(null);
    }
  };

  return (
    <SettingsSectionShell
      eyebrow={t('pages-settings:server-settings.settings-server')}
      title={t('common:server')}
      description={t('pages-settings:server-settings.manage-server-remote-access-device-invitations-auto-reconnect-an')}
      onBack={onBack}
      backLabel={backLabel}
    >
      {!hasSharedAccess ? (
        <>
          <PairingCard onPaired={() => undefined} />
          <Text style={ui.footnote}>
            {t('pages-settings:server-settings.once-connected-to-a-server-you-can-generate-device-invitations-m')}
          </Text>
        </>
      ) : (
        <>
          <Card>
            <View style={ui.rowBetween}>
              <View style={styles.flex}>
                <Text style={ui.eyebrow}>{t('pages-settings:server-settings.server-remote-server-access')}</Text>
                <Text style={ui.sectionTitle}>{t('common:server-remote-access')}</Text>
              </View>
              <StatusBadge snapshot={snapshot} />
            </View>

            {snapshot.error ? <Alert message={snapshot.error} /> : null}
            {error ? <Alert message={error} /> : null}
            {snapshot.phase === 'paused' ? (
              <Text style={ui.footnote}>
                {t('pages-settings:server-settings.sync-is-paused-resume-sync-in-overview-first')}
              </Text>
            ) : null}
            <Button
              label={t('pages-settings:server-settings.reconnect-now')}
              color="primary"
              loading={reconnecting}
              disabled={snapshot.phase === 'paused'}
              onPress={() => void reconnect()}
              block
              style={styles.fullButton}
            />
            <Button
              label={t('pages-settings:server-settings.leave-server-device-network')}
              color="danger"
              disabled={leaveSharedBusy}
              onPress={() => setConfirmLeaveShared(true)}
              block
              style={styles.fullButton}
            />
          </Card>

          <AddDevicePanel snapshot={snapshot} />

          <Card>
            <Text style={ui.eyebrow}>{t('pages-settings:server-settings.reconnect-auto-reconnect')}</Text>
            <Text style={ui.sectionTitle}>{t('pages-settings:server-settings.offline-reconnect')}</Text>
            <Text style={ui.body}>
              {t('pages-settings:server-settings.after-a-disconnection-auto-reconnect-intervals-increase-graduall')}
            </Text>
            {reconnectPaused ? (
              <View style={styles.pausedCard}>
                <Text style={styles.pausedTitle}>{t('pages-settings:server-settings.auto-reconnect-paused')}</Text>
                <Text style={styles.pausedText}>
                  {t('pages-settings:server-settings.to')} {new Date(reconnectPausedUntil).toLocaleString()}
                  {t('pages-settings:server-settings.lan-direct-connections-are-unaffected')}
                </Text>
                <Button
                  label={
                    reconnectBusy === 'resume'
                      ? t('common:resuming')
                      : t('pages-settings:server-settings.resume-auto-reconnect')
                  }
                  disabled={reconnectBusy !== null}
                  onPress={() => void resumeReconnect()}
                  style={styles.pausedButton}
                />
              </View>
            ) : (
              <View style={styles.reconnectRow}>
                <Select
                  label={t('pages-settings:server-settings.auto-reconnect-pause-duration')}
                  value={pauseMinutes}
                  options={RECONNECT_PAUSE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
                  onChange={setPauseMinutes}
                  disabled={reconnectBusy !== null}
                  style={styles.reconnectSelect}
                />
                <Button
                  label={
                    reconnectBusy === 'pause'
                      ? t('common:pausing')
                      : t('pages-settings:server-settings.pause-auto-reconnect')
                  }
                  disabled={reconnectBusy !== null}
                  onPress={() => void pauseReconnect(pauseMinutes)}
                  style={styles.reconnectAction}
                />
              </View>
            )}
          </Card>

          <ConfirmDialog
            visible={confirmLeaveShared}
            title={t('pages-settings:server-settings.leave-server-device-network-2')}
            description={t(
              'pages-settings:server-settings.after-leaving-this-device-will-stop-syncing-with-the-current-ser',
            )}
            confirmLabel={t('pages-settings:server-settings.leave')}
            busy={leaveSharedBusy}
            onConfirm={() => void leaveSharedGroup()}
            onCancel={() => {
              if (!leaveSharedBusy) setConfirmLeaveShared(false);
            }}
          />
        </>
      )}
    </SettingsSectionShell>
  );
}

/**
 * Phone-side inviter. The one-time code is short-lived and only kept in
 * memory; a new device can use the server module on any device to join.
 */
function AddDevicePanel({ snapshot }: { snapshot: RuntimeSnapshot }) {
  const { t } = useTranslation();
  const [invite, setInvite] = useState<{
    uri: string;
    expiresAtMs: number;
    png: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [acknowledgedSas, setAcknowledgedSas] = useState<string | null>(null);
  const handledOutcome = useRef<number | null>(null);

  useEffect(() => {
    if (!invite) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [invite]);

  const remaining = invite ? Math.max(0, invite.expiresAtMs - nowMs) : 0;
  const expired = invite !== null && remaining <= 0;
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  const sas = invite ? snapshot.pairingSas : null;
  const sasAcknowledged = sas !== null && acknowledgedSas === sas;
  const candidateName = snapshot.pairingCandidateName?.trim() || shortId(snapshot.pairingCandidateId);

  useEffect(() => {
    // A confirmed or abandoned invitation closes its code card, just like the
    // desktop does; the outcome itself is toasted by Layout.
    const outcome = snapshot.pairingOutcome;
    if (!outcome || outcome.id === handledOutcome.current) return;
    handledOutcome.current = outcome.id;
    setInvite(null);
    setAcknowledgedSas(null);
    setError(null);
    setCopied(false);
  }, [snapshot.pairingOutcome]);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const created = await runtime.createPairingInvitation();
      let png: string | null = null;
      if (nectoNative?.encodeQr) {
        try {
          png = await nectoNative.encodeQr(created.uri, 640);
        } catch {
          png = null;
        }
      }
      setInvite({ ...created, png });
      setAcknowledgedSas(null);
      setNowMs(Date.now());
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    runtime.cancelPairingInvitation();
    setInvite(null);
    setAcknowledgedSas(null);
    setError(null);
  };

  const copy = async () => {
    if (!invite || !nectoNative) return;
    try {
      await nectoNative.writeClipboard(invite.uri);
      setCopied(true);
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  return (
    <Card>
      <Text style={ui.eyebrow}>{t('pages-settings:server-settings.server-server-device-management')}</Text>
      <Text style={ui.sectionTitle}>{t('pages-settings:server-settings.server-device-management')}</Text>
      <Text style={ui.body}>
        {t('pages-settings:server-settings.manage-member-invitations-for-the-current-server-here-on-the-new')}
      </Text>
      {snapshot.phase !== 'online' ? (
        <Text style={ui.footnote}>
          {snapshot.phase === 'paused'
            ? t('pages-settings:server-settings.sync-is-paused-resume-sync-in-overview-first-2')
            : t('pages-settings:server-settings.connect-to-the-server-to-generate-a-server-invite-local-use-is-u')}
        </Text>
      ) : null}
      {error ? <Alert message={error} /> : null}
      <Button
        label={
          invite
            ? t('pages-settings:server-settings.regenerate-pairing-code')
            : busy
              ? t('common:generating')
              : t('pages-settings:server-settings.generate-pairing-code')
        }
        onPress={() => void create()}
        color="primary"
        disabled={busy || snapshot.phase !== 'online'}
        block
        style={styles.fullButton}
      />
      {invite ? (
        <View style={styles.inviteBox}>
          {invite.png && !expired ? (
            <Image
              accessibilityLabel={t('pages-settings:server-settings.pairing-qr-code')}
              source={{ uri: `data:image/png;base64,${invite.png}` }}
              style={styles.inviteQr}
            />
          ) : null}
          <View style={styles.inviteMetaRow}>
            <Text style={[styles.inviteMeta, expired && { color: C.danger }]}>
              {expired
                ? t('common:expired-generate-a-new-one')
                : t('common:expires-in', { 0: minutes, 1: seconds.toString().padStart(2, '0') })}
            </Text>
            <Button
              label={
                copied
                  ? t('pages-settings:server-settings.copied')
                  : t('pages-settings:server-settings.copy-pairing-code')
              }
              onPress={() => void copy()}
              size="small"
              disabled={expired}
            />
          </View>
          {sas ? (
            <View style={styles.pendingRow}>
              <Text style={styles.pendingText}>
                {t('common:new-device-is-pairing-check-the-6-digit-verification-code', { 0: candidateName })}
              </Text>
              {sasAcknowledged ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('common:view-verification-code')}
                  onPress={() => setAcknowledgedSas(null)}
                  hitSlop={8}
                >
                  <Text style={styles.reviewLink}>{t('common:view-verification-code')}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <Text style={[styles.inviteHint, expired && { color: C.danger }]}>
              {expired
                ? t('pages-settings:server-settings.the-pairing-code-has-expired-tap-generate-new-pairing-code')
                : t('pages-settings:server-settings.waiting-for-a-new-device-to-connect-with-a-pairing-code')}
            </Text>
          )}
          <Button
            label={t('pages-settings:server-settings.close-pairing-code')}
            onPress={close}
            block
            style={styles.fullButton}
          />
        </View>
      ) : null}
      <Text style={ui.footnote}>
        {t('pages-settings:server-settings.the-pairing-code-is-kept-on-this-device-for-5-minutes-only-and-c')}
      </Text>
      <SasDialog
        mode="invite"
        sas={sas && !sasAcknowledged ? sas : null}
        candidateId={snapshot.pairingCandidateId}
        candidateName={snapshot.pairingCandidateName}
        onConfirm={() => {
          if (snapshot.pairingSas) setAcknowledgedSas(snapshot.pairingSas);
        }}
      />
    </Card>
  );
}

export default ServerSection;
