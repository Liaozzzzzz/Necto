const path = require('path');

module.exports = {
  preset: 'react-native',
  setupFiles: ['./jest.setup.js'],
  // core-ts lives outside the app root and is symlinked under node_modules;
  // its Babel runtime and @noble dependencies must resolve from the app.
  modulePaths: [path.resolve(__dirname, 'node_modules')],
  transformIgnorePatterns: [
    'node_modules/(?!(?:\\.pnpm/@noble[^/]*/|@react-native(?:-async-storage)?/|@react-navigation/|(?:jest-)?react-native/|react-native-safe-area-context/|react-native-screens/|@necto/core-ts/|@noble/))',
  ],
};
