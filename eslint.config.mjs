// 未定義の名前・使われていない名前を見つけるための最小の設定(書式はそろえない)
import globals from 'globals';

// sherpa-onnx のスクリプトがブラウザに置く名前
const sherpaGlobals = { OfflineRecognizer: 'readonly', createVad: 'readonly', CircularBuffer: 'readonly' };

const rules = {
  'no-undef': 'error',
  'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
  'no-dupe-keys': 'error',
  'no-unreachable': 'warn',
  'no-const-assign': 'error',
  'no-import-assign': 'error',
};

export default [
  { ignores: ['node_modules/**', '.cache/**', 'models/**', 'public/vendor/**', 'functions/node_modules/**', 'functions/server.mjs', 'functions/lib/**', 'tools/**'] },
  { files: ['server.mjs', 'lib/**/*.mjs', 'scripts/**/*.mjs', 'functions/index.js', 'eslint.config.mjs'], languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node }, rules },
  { files: ['public/**/*.js'], languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.browser, ...globals.audioWorklet, ...sherpaGlobals } }, rules },
];
