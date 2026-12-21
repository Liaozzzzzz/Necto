import React, {useEffect, useState} from 'react';
import {StyleSheet, Text, TextInput, View} from 'react-native';
import type {RuntimeSnapshot} from '../../runtime';
import {mobileRuntime as runtime} from '../../appRuntime';
import {useAppToast} from '../../components/AppToast';
import {Button, Panel, errorText, ui} from '../../ui';
import {C} from '../../theme';
import {SettingsSectionShell} from './SettingsSectionShell';

export function LimitsSection({
  snapshot,
  onBack,
}: {
  snapshot: RuntimeSnapshot;
  onBack: () => void;
}) {
  const {showToast} = useAppToast();
  const [busy, setBusy] = useState<'files' | 'clips' | null>(null);
  const [fileLimit, setFileLimit] = useState(
    String(snapshot.maxConcurrentIncomingFiles ?? 3),
  );
  const [clipAge, setClipAge] = useState(
    String(snapshot.autoApplyMaxAgeMinutes ?? 10),
  );

  useEffect(() => {
    setFileLimit(String(snapshot.maxConcurrentIncomingFiles ?? 3));
  }, [snapshot.maxConcurrentIncomingFiles]);

  useEffect(() => {
    setClipAge(String(snapshot.autoApplyMaxAgeMinutes ?? 10));
  }, [snapshot.autoApplyMaxAgeMinutes]);

  const saveFileLimit = async () => {
    if (busy) return;
    setBusy('files');
    try {
      const value = Number(fileLimit);
      if (
        fileLimit.trim() === '' ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 32
      ) {
        throw new Error(
          '同时接收的文件数量需要在 0 到 32 之间（0 表示不限制）。',
        );
      }
      await runtime.setMaxConcurrentIncomingFiles(value);
      setFileLimit(String(value));
      showToast('已保存同时接收的文件数量。');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  };

  const saveClipAge = async () => {
    if (busy) return;
    setBusy('clips');
    try {
      const value = Number(clipAge);
      if (
        clipAge.trim() === '' ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 10080
      ) {
        throw new Error(
          '剪贴板自动应用时长需要在 0 到 10080 分钟之间（0 表示不限制）。',
        );
      }
      await runtime.setAutoApplyMaxAgeMinutes(value);
      setClipAge(String(value));
      showToast('已保存剪贴板自动应用时长。');
    } catch (caught) {
      showToast(errorText(caught), 'danger');
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsSectionShell
      eyebrow="SETTINGS · 文件与剪贴板"
      title="文件与剪贴板"
      description="控制同一时间接收的文件数量，以及重连补同步时自动应用剪贴板的时间范围。"
      onBack={onBack}>
      <Panel>
        <Text style={ui.eyebrow}>FILES · 文件</Text>
        <Text style={ui.sectionTitle}>同时接收的文件数量</Text>
        <Text style={ui.body}>
          同一时间最多接收多少个文件；超过数量的文件会排队，等前面的文件完成后再依次接收。0
          表示不限制。
        </Text>
        <View style={styles.inputRow}>
          <TextInput
            accessibilityLabel="同时接收的文件数量"
            style={styles.numberInput}
            value={fileLimit}
            onChangeText={setFileLimit}
            keyboardType="number-pad"
            maxLength={2}
          />
          <Button
            label={busy === 'files' ? '保存中…' : '保存'}
            variant="secondary"
            accessibilityLabel="保存同时接收的文件数量"
            disabled={busy !== null}
            onPress={() => void saveFileLimit()}
          />
        </View>

        <View style={styles.divider} />

        <Text style={ui.eyebrow}>CLIPBOARD · 剪贴板</Text>
        <Text style={ui.sectionTitle}>补同步自动应用最近分钟数</Text>
        <Text style={ui.body}>
          重连补同步时，超过下面分钟数的远端剪贴板只写入历史，不自动覆盖当前剪贴板。0
          表示不限制。
        </Text>
        <View style={styles.inputRow}>
          <TextInput
            accessibilityLabel="补同步自动应用最近分钟数"
            style={styles.numberInput}
            value={clipAge}
            onChangeText={setClipAge}
            keyboardType="number-pad"
            maxLength={5}
          />
          <Button
            label={busy === 'clips' ? '保存中…' : '保存'}
            variant="secondary"
            accessibilityLabel="保存补同步自动应用分钟数"
            disabled={busy !== null}
            onPress={() => void saveClipAge()}
          />
        </View>
      </Panel>
    </SettingsSectionShell>
  );
}

const styles = StyleSheet.create({
  inputRow: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4},
  numberInput: {
    minWidth: 88,
    borderWidth: 1,
    borderColor: C.divider,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    fontWeight: '600',
    color: C.ink,
    backgroundColor: C.paperInput,
  },
  divider: {
    borderTopWidth: 1,
    borderTopColor: C.divider,
    marginTop: 16,
    marginBottom: 14,
  },
});
