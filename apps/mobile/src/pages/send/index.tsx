import {useAppPreferences} from '@/preferences';
import React, {useState} from 'react';
import {Text, View} from 'react-native';
import type {RuntimeSnapshot} from '@/services/runtime';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {
  useAppToast,
  Button,
  PageHeading,
  PageScroll,
  Panel,
  TextField,
} from '@/components';
import {nectoNative} from '@/services/native';
import {C} from '@/constants/theme';
import {errorText} from '@/utils';
import {ui} from '@/styles/common.styles';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function SendPage({
  snapshot,
  draft,
  onDraftChange,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  draft: string;
  onDraftChange: (text: string) => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  useAppPreferences();
  const {showToast} = useAppToast();
  const [sending, setSending] = useState(false);
  const online = snapshot.phase === 'online';
  const hasTarget = snapshot.paired && !snapshot.revoked;
  const canSend =
    hasTarget && snapshot.phase !== 'paused' && snapshot.phase !== 'loading';

  const send = async () => {
    if (!draft.trim() || sending || !canSend) return;
    setSending(true);
    try {
      const via = await runtime.sendText(draft, {localFirst: true});
      if (via === 'saved-local') {
        showToast(t('common:sensitive-content-saved-locally'), 'info');
        return;
      }
      onDraftChange('');
      showToast(
        via === 'hub'
          ? t('pages-send:index.sent-to-other-devices')
          : via === 'lan'
          ? t('pages-send:index.sent-over-lan')
          : via === 'relay'
          ? t('pages-send:index.sent-over-the-fallback-route')
          : via === 'queued'
          ? t('pages-send:index.saved-to-this-devices-history-and-queued-to-send')
          : t('pages-send:index.sent-via-direct-connection'),
      );
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setSending(false);
    }
  };

  const fillFromClipboard = async () => {
    if (!canSend) return;
    try {
      const clip = await nectoNative?.readClipboard();
      if (!clip || !clip.hasText || !clip.text) {
        showToast(t('pages-send:index.theres-no-text-in-the-clipboard'), 'danger');
        return;
      }
      if (clip.sensitive) {
        showToast(t('common:the-system-marked-this-clipboard-content-as-sensitive-so-it-was'), 'danger');
        return;
      }
      onDraftChange(clip.text);
      showToast(t('pages-send:index.current-clipboard-content-filled-in-you-can-keep-editing'));
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    }
  };

  return (
    <PageScroll
      header={
        <PageHeading
          eyebrow={t('pages-send:index.send-send-content')}
          title={t('common:content-to-send')}
          description={t('pages-send:index.type-text-or-share-files-from-the-share-menu-clipboard-content-s')}
          showBack={onBack !== undefined}
          onBack={onBack}
          backLabel={t('common:back-to-content')}
        />
      }>
      <Panel>
        <Text style={ui.eyebrow}>{t('pages-send:index.text-send-text')}</Text>
        <Text style={ui.sectionTitle}>{t('pages-send:index.send-text')}</Text>
        <Text style={ui.body}>
          {t('pages-send:index.sent-as-soon-as-you-type-it-sent-items-will-appear-in-clipboard')}</Text>
        <TextField
          accessibilityLabel={t('pages-send:index.text-to-send')}
          style={styles.composer}
          value={draft}
          onChangeText={onDraftChange}
          placeholder={
            !hasTarget
              ? t('pages-send:index.no-devices-can-receive-content-yet-connect-one-from-the-devices')
              : snapshot.phase === 'paused'
              ? t('pages-send:index.sync-paused-resume-to-send')
              : online
              ? t('pages-send:index.enter-text-to-send')
              : t('pages-send:index.will-try-sending-over-lan')
          }
          placeholderTextColor={C.faint}
          multiline
          textAlignVertical="top"
          editable={canSend}
        />
        <View style={styles.composerActions}>
          <Button
            label={t('pages-send:index.fill-with-clipboard-text')}
            disabled={!canSend || sending}
            onPress={() => void fillFromClipboard()}
            style={styles.flexButton}
          />
          <Button
            label={
              sending
                ? t('pages-send:index.sending')
                : snapshot.phase === 'paused'
                ? t('common:sync-paused')
                : hasTarget && !online
                ? t('pages-send:index.lan-sending')
                : t('common:send')
            }
            color="primary"
            disabled={!canSend || !draft.trim() || sending}
            onPress={() => void send()}
            style={styles.flexButton}
          />
        </View>
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>{t('common:files-files')}</Text>
        <Text style={ui.sectionTitle}>{t('pages-send:index.send-files-from-the-share-menu')}</Text>
        <Text style={ui.body}>
          {t('pages-send:index.tap-share-in-photos-files-or-another-app-and-choose-necto-to-sen')}</Text>
        <Text style={ui.footnote}>
          {t('pages-send:index.files-are-sent-over-the-encrypted-file-channel-and-added-to-file')}</Text>
      </Panel>
    </PageScroll>
  );
}

export default SendPage;
