module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // 与参考项目一致：只允许常见的 conventional commit type
    'type-enum': [
      2,
      'always',
      ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'chore', 'revert', 'build'],
    ],
    'subject-case': [0],
  },
};
