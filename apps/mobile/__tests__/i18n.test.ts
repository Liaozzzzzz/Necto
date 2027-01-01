import { DEFAULT_LOCALE, getActiveLocale, i18n, setActiveLocale, t, translate } from '@/i18n';

afterEach(() => setActiveLocale(DEFAULT_LOCALE));

test('resolves a semantic key from the Chinese and English catalogues', () => {
  expect(translate('zh-CN', 'common:settings')).toBe('设置');
  expect(translate('en-US', 'common:settings')).toBe('Settings');
  expect(translate('en-US', 'missing.message.key')).toBe('missing.message.key');
});

test('resolves namespaced keys with dotted flat keys', () => {
  expect(translate('en-US', 'common:cancel')).toBe('Cancel');
  expect(translate('zh-CN', 'pages-settings:appearance-settings.theme')).toBe('主题');
  expect(translate('en-US', 'pages-settings:appearance-settings.theme')).toBe('Theme');
});

test('uses i18next plural rules for English and Chinese', () => {
  expect(translate('en-US', 'pages-settings:server-settings.minutes', { 0: 1, count: 1 })).toBe('1 minute');
  expect(translate('en-US', 'pages-settings:server-settings.minutes', { 0: 2, count: 2 })).toBe('2 minutes');
  expect(translate('zh-CN', 'pages-settings:server-settings.minutes', { 0: 1, count: 1 })).toBe('1 分钟');
  expect(translate('zh-CN', 'pages-settings:server-settings.minutes', { 0: 2, count: 2 })).toBe('2 分钟');
});

test('interpolates positional and named parameters', () => {
  expect(translate('en-US', 'pages-settings:server-settings.minutes', [5])).toBe('5 minutes');
  expect(
    translate(
      'en-US',
      'pages-settings:appearance-settings.current-appearance-current-language-these-preferences-arent-sync',
      {
        theme: 'Blue',
        locale: 'English',
      },
    ),
  ).toContain('Blue');
});

test('is initialized by i18next and follows the active locale', () => {
  expect(i18n.isInitialized).toBe(true);
  expect(getActiveLocale()).toBe('zh-CN');
  setActiveLocale('en-US');
  expect(i18n.language).toBe('en-US');
  expect(t('common:paused')).toBe('Paused');
});
