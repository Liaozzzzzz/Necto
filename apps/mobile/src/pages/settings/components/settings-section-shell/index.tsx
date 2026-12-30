import {t} from '@/i18n';
import React, {type PropsWithChildren} from 'react';
import {PageHeading, PageScroll, Panel} from '@/components';

/** Shared back header for the settings sub-pages opened from the menu. */
export function SettingsSectionShell({
  eyebrow,
  title,
  description,
  onBack,
  backLabel = t('pages-settings:components.settings-section-shell.index.back-to-settings'),
  card = false,
  children,
}: PropsWithChildren<{
  eyebrow: string;
  title: string;
  description: string;
  onBack: () => void;
  /** Back label; sections opened from the devices tab say where they go. */
  backLabel?: string;
  /** Wrap the heading and content together in one outer card. */
  card?: boolean;
}>) {
  return (
    <PageScroll
      header={
        <PageHeading
          eyebrow={eyebrow}
          title={title}
          description={description}
          showBack
          onBack={onBack}
          backLabel={backLabel}
        />
      }>
      {card ? (
        <Panel testID="settings-section-card">{children}</Panel>
      ) : (
        children
      )}
    </PageScroll>
  );
}
