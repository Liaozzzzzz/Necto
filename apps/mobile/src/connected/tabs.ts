export type ConnectedTab =
  | 'overview'
  | 'history'
  | 'files'
  | 'devices'
  | 'settings';

export const CONNECTED_TABS: Array<{
  key: ConnectedTab;
  label: string;
  glyph: string;
}> = [
  {key: 'overview', label: '总览', glyph: '⌂'},
  {key: 'history', label: '历史', glyph: '☰'},
  {key: 'files', label: '文件', glyph: '▤'},
  {key: 'devices', label: '设备', glyph: '▣'},
  {key: 'settings', label: '设置', glyph: '⚙'},
];
