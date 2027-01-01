import React from 'react';
import { View } from 'react-native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { C } from '@/constants/theme';
import { statusLabel } from '@/utils';
import { Tag, type TagTone } from '../tag';
import styles from './styles';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function StatusBadge({ snapshot }: { snapshot: RuntimeSnapshot }) {
  const { t } = useTranslation();
  // Server revocation is scoped to the server access; the top badge reflects
  // local availability unless an active server access is still connected.
  const tone: TagTone =
    snapshot.paired && snapshot.revoked
      ? 'danger'
      : snapshot.phase === 'online'
        ? 'accent'
        : snapshot.phase === 'connecting'
          ? 'gold'
          : snapshot.phase === 'error' || snapshot.phase === 'offline'
            ? 'danger'
            : 'neutral';
  const color = tone === 'accent' ? C.accent : tone === 'gold' ? C.gold : tone === 'danger' ? C.danger : C.muted;
  return (
    <Tag
      variant="outlined"
      tone={tone}
      icon={<View style={[styles.dot, { backgroundColor: color }]} />}
      accessibilityLabel={t('components:status-badge.index.connection-status', { 0: statusLabel(snapshot) })}
    >
      {statusLabel(snapshot)}
    </Tag>
  );
}

export default StatusBadge;
