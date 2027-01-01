import React from 'react';
import { ListItem, Switch } from '@/components';

/** Read-only label on the left, Switch on the right. */
export function SettingSwitchRow({
  testID,
  title,
  description,
  checked,
  onChange,
  disabled = false,
  loading = false,
  divider = false,
}: {
  testID?: string;
  title: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  loading?: boolean;
  divider?: boolean;
}) {
  return (
    <ListItem
      testID={testID}
      title={title}
      description={description}
      divider={divider}
      extra={
        <Switch
          testID={testID ? `${testID}-switch` : undefined}
          accessibilityLabel={title}
          checked={checked}
          onChange={onChange}
          disabled={disabled}
          loading={loading}
        />
      }
    />
  );
}

export default SettingSwitchRow;
