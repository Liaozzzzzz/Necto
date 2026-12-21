import React, {type PropsWithChildren} from 'react';
import {View} from 'react-native';
import {C} from '@/constants/theme';
import {Button, Chevron, PageHeading, Panel} from '@/components';
import styles from './styles';

/** Shared back header for the settings sub-pages opened from the menu. */
export function SettingsSectionShell({
  eyebrow,
  title,
  description,
  onBack,
  card = false,
  children,
}: PropsWithChildren<{
  eyebrow: string;
  title: string;
  description: string;
  onBack: () => void;
  /** Wrap the heading and content together in one outer card. */
  card?: boolean;
}>) {
  return (
    <>
      <View style={styles.backRow}>
        <Button
          label="返回设置"
          variant="ghost"
          compact
          accessibilityLabel="返回设置"
          icon={<Chevron direction="left" color={C.accent} size={6} />}
          onPress={onBack}
        />
      </View>
      {card ? (
        <Panel testID="settings-section-card">
          <PageHeading
            eyebrow={eyebrow}
            title={title}
            description={description}
          />
          {children}
        </Panel>
      ) : (
        <>
          <PageHeading
            eyebrow={eyebrow}
            title={title}
            description={description}
          />
          {children}
        </>
      )}
    </>
  );
}
