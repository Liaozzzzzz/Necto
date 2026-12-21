import React, {useState} from 'react';
import type {RuntimeSnapshot} from '../runtime';
import {SettingsMenu, type SettingsSectionKey} from './settings/SettingsMenu';
import {DeviceSection} from './settings/DeviceSection';
import {SyncSection} from './settings/SyncSection';
import {LimitsSection} from './settings/LimitsSection';
import {NotificationsSection} from './settings/NotificationsSection';
import {BatterySection} from './settings/BatterySection';
import {AboutSection} from './settings/AboutSection';

/**
 * Settings root is a compact menu; each category opens a focused sub-page so
 * the main screen stays short and every form has room for its own controls.
 */
export function SettingsTab({snapshot}: {snapshot: RuntimeSnapshot}) {
  const [section, setSection] = useState<SettingsSectionKey | null>(null);
  const onBack = () => setSection(null);

  switch (section) {
    case 'device':
      return <DeviceSection snapshot={snapshot} onBack={onBack} />;
    case 'sync':
      return <SyncSection snapshot={snapshot} onBack={onBack} />;
    case 'limits':
      return <LimitsSection snapshot={snapshot} onBack={onBack} />;
    case 'notifications':
      return <NotificationsSection snapshot={snapshot} onBack={onBack} />;
    case 'battery':
      return <BatterySection snapshot={snapshot} onBack={onBack} />;
    case 'about':
      return <AboutSection snapshot={snapshot} onBack={onBack} />;
    default:
      return <SettingsMenu snapshot={snapshot} onOpen={setSection} />;
  }
}
