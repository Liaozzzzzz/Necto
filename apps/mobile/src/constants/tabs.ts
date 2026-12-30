export type ConnectedTab =
  | 'overview'
  | 'content'
  | 'devices'
  | 'settings';

export const CONNECTED_TABS: Array<{
  key: ConnectedTab;
  label: string;
}> = [
  {key: 'overview', label: 'common:overview'},
  {key: 'content', label: 'common:content'},
  {key: 'devices', label: 'common:devices'},
  {key: 'settings', label: 'common:settings'},
];
