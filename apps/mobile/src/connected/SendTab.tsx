import React, {useState} from 'react';
import {StyleSheet, Text, TextInput, View} from 'react-native';
import type {RuntimeSnapshot} from '../runtime';
import {mobileRuntime as runtime} from '../appRuntime';
import {nectoNative} from '../native';
import {C} from '../theme';
import {Button, ErrorBanner, PageHeading, Panel, errorText, ui} from '../ui';

const FORMATS = ['文字', 'HTML', 'RTF', 'PNG 图片', '文件'];

export function SendTab({
  snapshot,
  draft,
  onDraftChange,
}: {
  snapshot: RuntimeSnapshot;
  draft: string;
  onDraftChange: (text: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [sendingClipboard, setSendingClipboard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const online = snapshot.phase === 'online';
  const canSend =
    snapshot.paired &&
    !snapshot.revoked &&
    snapshot.phase !== 'paused' &&
    snapshot.phase !== 'loading';

  const send = async () => {
    if (!draft.trim() || sending || !canSend) return;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const via = await runtime.sendText(draft);
      onDraftChange('');
      setNotice(
        via === 'hub'
          ? '已发送给其他设备。'
          : via === 'lan'
            ? '已通过局域网发送。'
            : via === 'relay'
              ? '已通过备用线路发送。'
              : '已通过直连发送。',
      );
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setSending(false);
    }
  };

  const sendClipboard = async () => {
    if (!canSend || sendingClipboard) return;
    setSendingClipboard(true);
    setError(null);
    setNotice(null);
    try {
      await runtime.sendClipboardRich();
      setNotice('已发送当前剪贴板内容。');
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setSendingClipboard(false);
    }
  };

  const fillFromClipboard = async () => {
    if (!canSend) return;
    setError(null);
    setNotice(null);
    try {
      const clip = await nectoNative?.readClipboard();
      if (!clip || !clip.hasText || !clip.text) {
        setError('剪贴板中没有文本。');
        return;
      }
      if (clip.sensitive) {
        setError('系统将这条剪贴板内容标记为敏感，已跳过。');
        return;
      }
      onDraftChange(clip.text);
      setNotice('已填入当前剪贴板内容，可以继续编辑。');
    } catch (caught) {
      setError(errorText(caught));
    }
  };

  return (
    <>
      <PageHeading
        eyebrow="SEND · 主动发送"
        title="主动发送"
        description="不用先复制。把文字、带格式的剪贴板内容、图片或文件直接发送给同一设备组的其他设备。"
      />

      {snapshot.phase === 'paused' ? (
        <Panel style={styles.pausedPanel}>
          <Text style={styles.pausedText}>
            同步已暂停，恢复后才能主动发送。已保存的历史不受影响。
          </Text>
        </Panel>
      ) : null}

      {error ? <ErrorBanner message={error} /> : null}
      {notice ? (
        <Text accessibilityRole="alert" style={styles.successText}>
          {notice}
        </Text>
      ) : null}

      <Panel>
        <Text style={ui.eyebrow}>TEXT · 发送文字</Text>
        <Text style={ui.sectionTitle}>发送文字</Text>
        <Text style={ui.body}>
          输入后直接发送；不需要先写入系统剪贴板，发送记录仍会出现在剪贴板历史中。
        </Text>
        <TextInput
          accessibilityLabel="要发送的文字"
          style={[ui.input, styles.composer]}
          value={draft}
          onChangeText={value => {
            onDraftChange(value);
            setNotice(null);
            setError(null);
          }}
          placeholder={
            snapshot.phase === 'paused'
              ? '同步已暂停，恢复后可发送'
              : online
                ? '输入要发送的文字…'
                : 'NAS 未连接，将尝试通过局域网发送…'
          }
          placeholderTextColor={C.faint}
          multiline
          textAlignVertical="top"
          editable={canSend}
        />
        <View style={styles.composerActions}>
          <Button
            label="填入剪贴板文本"
            variant="secondary"
            disabled={!canSend || sending}
            onPress={() => void fillFromClipboard()}
            style={styles.flexButton}
          />
          <Button
            label={
              sending
                ? '发送中…'
                : snapshot.phase === 'paused'
                  ? '同步已暂停'
                  : online
                    ? '发送'
                    : '局域网发送'
            }
            variant="primary"
            disabled={!canSend || !draft.trim() || sending}
            onPress={() => void send()}
            style={styles.flexButton}
          />
        </View>
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>CLIPBOARD · 当前剪贴板</Text>
        <Text style={ui.sectionTitle}>发送当前剪贴板</Text>
        <Text style={ui.body}>
          自动选择最完整的一种格式：HTML、RTF、PNG
          图片或纯文字；内容过大时自动退回可发送的下一层格式。
        </Text>
        <View style={styles.formats} accessibilityLabel="支持的剪贴板格式">
          {FORMATS.map(format => (
            <View key={format} style={styles.formatChip}>
              <Text style={styles.formatText}>{format}</Text>
            </View>
          ))}
        </View>
        <Button
          label={sendingClipboard ? '正在发送剪贴板…' : '发送当前剪贴板'}
          variant="secondary"
          disabled={!canSend || sending || sendingClipboard}
          onPress={() => void sendClipboard()}
          style={styles.flexButton}
        />
        <Text style={ui.footnote}>
          系统标记为敏感的内容会跳过；带格式的剪贴板内容会按对应格式发送，发送记录会出现在剪贴板历史中。
        </Text>
      </Panel>

      <Panel>
        <Text style={ui.eyebrow}>FILES · 文件</Text>
        <Text style={ui.sectionTitle}>从分享菜单发送文件</Text>
        <Text style={ui.body}>
          在相册、文件管理或其他应用里点“分享”，选择 Necto，即可加密发送文档、图片、压缩包等任意格式的文件。NAS
          离线时也会尝试发送给同一局域网内的已配对设备；收到的文件会显示在文件历史中。
        </Text>
        <Text style={ui.footnote}>
          文件会通过加密文件通道发送，不写入剪贴板历史。
        </Text>
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  flexButton: {flex: 1},
  composer: {minHeight: 120, textAlignVertical: 'top'},
  composerActions: {flexDirection: 'row', gap: 10, marginTop: 10},
  successText: {
    fontSize: 11.5,
    lineHeight: 17,
    color: C.accent,
    marginBottom: 12,
  },
  pausedPanel: {backgroundColor: C.paperQuiet},
  pausedText: {fontSize: 11.5, lineHeight: 17, color: C.muted},
  formats: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
    marginBottom: 12,
  },
  formatChip: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: C.line,
    backgroundColor: C.paperQuiet,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  formatText: {fontSize: 10, fontWeight: '600', color: C.muted},
});
