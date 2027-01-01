import path from 'node:path';

/** Run the package's own ESLint config against the staged files (paths relative to the package). */
function lintIn(packageDir) {
  return (files) => {
    const relative = files.map((file) => JSON.stringify(path.relative(packageDir, file)));
    return `cd ${packageDir} && ./node_modules/.bin/eslint --fix ${relative.join(' ')}`;
  };
}

export default {
  'apps/admin/src/**/*.{ts,tsx}': lintIn('apps/admin'),
  'apps/desktop/frontend/src/**/*.{ts,tsx}': lintIn('apps/desktop/frontend'),
  'apps/mobile/{src,__tests__}/**/*.{ts,tsx}': lintIn('apps/mobile'),
  '*.{js,jsx,ts,tsx,json,css,html,md,mdx,yml,yaml}': 'prettier --write',
};
