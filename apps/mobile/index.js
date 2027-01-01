/**
 * @format
 */

import 'react-native-gesture-handler';
import 'react-native-get-random-values';
import { TextDecoder as TextDecoderPolyfill, TextEncoder as TextEncoderPolyfill } from 'text-encoding';
import { AppRegistry } from 'react-native';
import App from './src/App';
import { nectoHeadlessTask } from './src/services/headless';
import { name as appName } from './app.json';

if (typeof global.TextDecoder === 'undefined') {
  global.TextDecoder = TextDecoderPolyfill;
}
if (typeof global.TextEncoder === 'undefined') {
  global.TextEncoder = TextEncoderPolyfill;
}

AppRegistry.registerComponent(appName, () => App);
AppRegistry.registerHeadlessTask('NectoHeadless', () => nectoHeadlessTask);
