import React from 'react';
import {Text} from 'react-native';
import {ListItem} from '@/components';
import styles from './styles';

import '@/i18n';
import {useTranslation} from 'react-i18next';

/**
 * A settings row that owns the whole edit affordance: the title, description
 * and current value are read-only here, and tapping anywhere on the row opens
 * the matching editor dialog.
 */
export function EditableSettingRow({
  testID,
  title,
  description,
  value,
  onPress,
  divider = false,
  flush = false,
}: {
  testID: string;
  title: string;
  description?: string;
  value: string;
  onPress: () => void;
  divider?: boolean;
  /** Drop the horizontal list padding when the row sits in a Panel. */
  flush?: boolean;
}) {
  const {t} = useTranslation();
  return (
    <ListItem
      testID={testID}
      title={title}
      description={description}
      divider={divider}
      arrow
      onPress={onPress}
      accessibilityLabel={title}
      accessibilityHint={t(
        'pages-settings:components.editable-setting-row.tap-to-edit',
      )}
      accessibilityValue={{text: value}}
      extra={
        <Text numberOfLines={2} style={styles.value}>
          {value}
        </Text>
      }
      style={flush ? styles.flush : undefined}
    />
  );
}

export default EditableSettingRow;
