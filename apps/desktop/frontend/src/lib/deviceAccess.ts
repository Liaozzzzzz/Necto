import type { DesktopDevice, DesktopDeviceAccess, DesktopDeviceRoute } from '@/lib/types';
import { t } from '@/i18n';

/**
 * The durable access rows are the source of truth. Older test fixtures and
 * older native cores only had via_lan/via_server, so those two flags remain a
 * read-only fallback while the bridge rolls forward.
 */
export function deviceAccesses(device: DesktopDevice): DesktopDeviceAccess[] {
  if (device.accesses) return device.accesses;
  const accesses: DesktopDeviceAccess[] = [];
  if (device.via_lan) {
    accesses.push({ group_id: 'legacy:local', kind: 'local', state: 'active' });
  }
  if (device.via_server || (device.via_lan === undefined && device.via_server === undefined)) {
    accesses.push({ group_id: 'legacy:server', kind: 'server', state: 'active' });
  }
  return accesses;
}

export function deviceAccessKinds(device: DesktopDevice): Set<'local' | 'server'> {
  return new Set(deviceAccesses(device).map((access) => access.kind));
}

export function deviceHasLocalAccess(device: DesktopDevice | undefined): boolean {
  return Boolean(device && deviceAccesses(device).some((access) => access.kind === 'local'));
}

export function deviceHasServerAccess(device: DesktopDevice | undefined): boolean {
  return Boolean(device && deviceAccesses(device).some((access) => access.kind === 'server'));
}

/** Routes that are meaningful to show, deduplicated across access groups. */
export function deviceRoutes(device: DesktopDevice): DesktopDeviceRoute[] {
  if (device.routes) return device.routes;
  const routes: DesktopDeviceRoute[] = [];
  const kinds = deviceAccessKinds(device);
  const allAccess =
    kinds.size === 0 ? (['lan', 'server'] as const) : [...kinds].map((kind) => (kind === 'local' ? 'lan' : 'server'));
  if (allAccess.includes('lan')) {
    routes.push({
      group_id: 'legacy:local',
      transport: 'lan',
      state: device.direct_online ? 'connected' : device.lan_discovered ? 'discovered' : 'unknown',
      source: device.direct_online ? 'lan_direct' : device.lan_discovered ? 'lan_discovery' : 'lan',
      last_ok_ms: device.lan_last_success_ms,
    });
  }
  if (allAccess.includes('server')) {
    routes.push({
      group_id: 'legacy:server',
      transport: 'server',
      state: device.server_online ? 'connected' : 'unknown',
      source: 'server',
    });
  }
  return routes;
}

export function routeSummary(device: DesktopDevice): { label: string; tone: 'on' | 'hint' | 'off' } {
  const routes = deviceRoutes(device);
  const connected = routes.filter((route) => route.state === 'connected');
  const discovered = routes.some((route) => route.state === 'discovered');
  if (connected.some((route) => route.transport === 'lan')) {
    return { label: t('common:lan-direct'), tone: 'on' };
  }
  if (connected.some((route) => route.transport === 'server')) {
    return { label: t('lib:device-access.reachable-via-server'), tone: 'on' };
  }
  if (discovered) return { label: t('lib:device-access.discovered-not-connected'), tone: 'hint' };
  return { label: t('lib:device-access.offline'), tone: 'off' };
}

/** Human-readable route facts, with no merged "online" claim. */
export function routeBadgeLabels(device: DesktopDevice): string[] {
  const labels = new Set<string>();
  for (const route of deviceRoutes(device)) {
    if (route.transport === 'lan') {
      if (route.state === 'connected') labels.add(t('lib:device-access.lan-direct-available'));
      else if (route.state === 'discovered') labels.add(t('lib:device-access.found-on-lan-not-authenticated-yet'));
      else if (route.state === 'unavailable') labels.add(t('lib:device-access.lan-direct-unavailable'));
      continue;
    }
    if (route.state === 'connected') labels.add(t('lib:device-access.reachable-via-server'));
    else if (route.state === 'unavailable') labels.add(t('lib:device-access.server-unavailable'));
    else if (route.state === 'unknown') labels.add(t('lib:device-access.server-status-unknown'));
  }
  return [...labels];
}
