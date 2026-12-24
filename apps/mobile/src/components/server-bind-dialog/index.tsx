import React, {useEffect, useState} from 'react';
import {Modal, Text, View} from 'react-native';
import {Button} from '../button';
import {TextField} from '../text-field';
import {ui} from '@/styles/common.styles';
import styles from './styles';

/**
 * Ask for the same server address and one-time bind token as the settings
 * page before a server-less (LAN-only) group attempts to reconnect.
 */
export function ServerBindDialog({
  visible,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (serverURL: string, token: string) => void;
}) {
  const [serverURL, setServerURL] = useState('');
  const [token, setToken] = useState('');

  useEffect(() => {
    if (!visible) return;
    setServerURL('');
    setToken('');
  }, [visible]);

  return (
    <Modal
      transparent
      visible={visible}
      animationType="fade"
      onRequestClose={() => {
        if (!busy) onCancel();
      }}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <Text style={ui.eyebrow}>SERVER · 服务器连接</Text>
          <Text accessibilityRole="header" style={styles.title}>
            连接到服务器
          </Text>
          <Text style={styles.description}>
            填写服务器地址和一次性绑定令牌。第一台设备需要令牌；完成准入后，其他成员只填同一个服务器地址即可。
          </Text>
          <Text style={styles.label}>服务器地址</Text>
          <TextField
            accessibilityLabel="服务器地址"
            value={serverURL}
            onChangeText={setServerURL}
            placeholder="http://192.168.1.10:8080"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            style={styles.input}
          />
          <Text style={styles.label}>一次性绑定令牌</Text>
          <TextField
            accessibilityLabel="一次性绑定令牌"
            value={token}
            onChangeText={setToken}
            placeholder="一次性绑定令牌（其他成员可留空）"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            editable={!busy}
            style={styles.input}
          />
          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          <View style={styles.actions}>
            <Button
              label="取消"
              variant="ghost"
              disabled={busy}
              onPress={onCancel}
              style={styles.action}
            />
            <Button
              label={busy ? '正在连接…' : '确认并连接'}
              variant="primary"
              disabled={busy || !serverURL.trim()}
              onPress={() => onConfirm(serverURL.trim(), token.trim())}
              style={styles.action}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export default ServerBindDialog;
