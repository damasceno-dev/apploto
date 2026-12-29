// Babel/NativeWind use the synchronous CommonJS config API even in this ESM app.
const path = require('node:path');

// `nativewind/babel` is `react-native-css-interop/babel`, which names
// `@babel/plugin-transform-react-jsx` without depending on it: under pnpm that name resolves only
// through the hoisted path the `expo` command shim sets, so a bundle run without it (Xcode's
// release bundle phase) failed. The same three plugins are listed here with the JSX plugin taken
// from `babel-preset-expo`, which depends on it.
const expoPreset = path.dirname(require.resolve('babel-preset-expo/package.json'));
const jsxPlugin = require.resolve('@babel/plugin-transform-react-jsx', { paths: [expoPreset] });

module.exports = function (api) {
  api.cache(true);
  return {
    presets: [
      ['babel-preset-expo', { jsxImportSource: 'nativewind' }],
      () => ({
        plugins: [
          require('react-native-css-interop/dist/babel-plugin').default,
          [jsxPlugin, { runtime: 'automatic', importSource: 'react-native-css-interop' }],
          'react-native-reanimated/plugin',
        ],
      }),
    ],
  };
};
