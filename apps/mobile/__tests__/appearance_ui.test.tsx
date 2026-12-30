import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  C,
  PALETTES,
  createThemedStyleSheet,
  getActiveTheme,
  setActiveTheme,
} from '@/constants/theme';
import {
  getActiveLocale,
  setActiveLocale,
  translate,
} from '@/i18n';
import {AppPreferencesProvider} from '@/preferences';
import {AppearanceSection} from '@/pages/settings/AppearanceSettings';
import {PREFERENCES_KEY} from '@/services/preferences';

afterEach(() => {
  jest.restoreAllMocks();
  setActiveTheme('pine');
  setActiveLocale('zh-CN');
});

function radio(
  renderer: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
  return renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'radio' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

test('theme palettes update the palette proxy and lazy style sheets', () => {
  const styles = createThemedStyleSheet(() => ({
    box: {backgroundColor: C.bg},
    label: {color: C.accent},
  }));

  expect(styles.box.backgroundColor).toBe(PALETTES.pine.bg);

  setActiveTheme('blue');
  expect(getActiveTheme()).toBe('blue');
  expect(C.bg).toBe(PALETTES.blue.bg);
  expect(styles.box.backgroundColor).toBe(PALETTES.blue.bg);
  expect(styles.label.color).toBe(PALETTES.blue.accent);

  setActiveTheme('teal');
  expect(styles.box.backgroundColor).toBe(PALETTES.teal.bg);
  expect(PALETTES.teal.accent).not.toBe(PALETTES.blue.accent);
});

test('appearance settings apply a theme and language immediately and persist them', async () => {
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <AppPreferencesProvider initial={{theme: 'pine', locale: 'zh-CN'}}>
        <AppearanceSection onBack={jest.fn()} />
      </AppPreferencesProvider>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(getActiveTheme()).toBe('pine');

  await act(async () => {
    radio(renderer!, '晴空').props.onPress();
  });
  expect(getActiveTheme()).toBe('blue');
  expect(radio(renderer, '晴空').props.accessibilityState.checked).toBe(true);

  await act(async () => {
    radio(renderer!, 'English').props.onPress();
  });
  expect(getActiveLocale()).toBe('en-US');
  expect(JSON.stringify(renderer.toJSON())).toContain(
    translate('en-US', 'common:appearance-language'),
  );
  expect(consoleError.mock.calls.flat().join(' ')).not.toContain(
    'Cannot update a component',
  );

  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  const saved = await AsyncStorage.getItem(PREFERENCES_KEY);
  expect(saved).toBeTruthy();
  expect(JSON.parse(saved as string)).toEqual({theme: 'blue', locale: 'en-US'});

  await act(async () => {
    renderer?.unmount();
  });
});
