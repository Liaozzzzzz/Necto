import React from 'react';
import type {StyleProp, ViewStyle} from 'react-native';
import {Tag} from '../tag';
import {Icon} from '../icons';
import {C} from '@/constants/theme';

import '@/i18n';
import { useTranslation } from 'react-i18next';

export function DirectionTag({
  outgoing,
  local = false,
  size = 'medium',
  style,
}: {
  outgoing: boolean;
  local?: boolean;
  size?: 'small' | 'medium' | 'large';
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const tone = local ? 'neutral' : outgoing ? 'accent' : 'info';
  const color = local ? C.muted : outgoing ? C.accent : C.info;
  return (
    <Tag
      tone={tone}
      size={size}
      style={style}
      icon={
        local ? undefined : (
          <Icon name={outgoing ? 'sent' : 'received'} size={11} color={color} />
        )
      }>
      {local ? t('common:this-device') : outgoing ? t('common:send') : t('components:direction-tag.index.received')}
    </Tag>
  );
}

export default DirectionTag;
