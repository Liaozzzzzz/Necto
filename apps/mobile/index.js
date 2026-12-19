/**
 * @format
 */

import 'react-native-get-random-values';
import {AppRegistry} from 'react-native';
import App from './App';
import {nectoHeadlessTask} from './src/headless';
import {name as appName} from './app.json';

AppRegistry.registerComponent(appName, () => App);
AppRegistry.registerHeadlessTask('NectoHeadless', () => nectoHeadlessTask);
