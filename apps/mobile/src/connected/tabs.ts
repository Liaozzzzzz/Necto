export type HistorySection = 'clipboard' | 'files';

export type ConnectedTab =
  | 'overview'
  | 'history'
  | 'devices'
  | 'settings';

export const CONNECTED_TABS: Array<{
  key: ConnectedTab;
  label: string;
}> = [
  {key: 'overview', label: '总览'},
  {key: 'history', label: '历史'},
  {key: 'devices', label: '设备'},
  {key: 'settings', label: '设置'},
];
