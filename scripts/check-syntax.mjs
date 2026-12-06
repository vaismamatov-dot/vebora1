import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function jsFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? jsFiles(join(directory, entry.name)) : /\.(mjs|js)$/.test(entry.name) ? [join(directory, entry.name)] : []);
}
const files = [...jsFiles('src'), ...jsFiles('public'), ...jsFiles('scripts')];
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log(`Syntax OK: ${files.length} JavaScript files.`);
