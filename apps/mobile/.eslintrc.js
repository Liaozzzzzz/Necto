module.exports = {
  root: true,
  extends: ['@react-native', 'prettier'],
  rules: {
    // 参考项目同样关闭：RN 页面内联渲染函数是既有写法
    'react/no-unstable-nested-components': 0,
    // `void promise` is the codebase's explicit fire-and-forget marker.
    'no-void': 0,
    // The protocol/crypto runtime uses bit masks and shifts on byte data.
    'no-bitwise': 0,
    // Translation aliases named `t` inside nested render helpers are intentional.
    '@typescript-eslint/no-shadow': ['warn', { allow: ['t'] }],
    // A few dynamic-only styles (flex: 1, transparent) are clearer inline.
    'react-native/no-inline-styles': 0,
  },
};
