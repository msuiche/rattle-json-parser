'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const test262Root = path.resolve(process.argv[2] || process.env.TEST262_ROOT || '');
const testDirectory = path.join(test262Root, 'test', 'built-ins', 'JSON', 'parse');
const timeout = Number(process.env.TEST262_TIMEOUT || 120000);
const child = path.join(__dirname, 'test262-child.js');

const files = fs.readdirSync(testDirectory).filter((name) => name.endsWith('.js')).sort();
let executions = 0;
const failures = [];

for (const name of files) {
  const file = path.join(testDirectory, name);
  const source = fs.readFileSync(file, 'utf8');
  const flags = source.match(/flags:\s*\[([^\]]*)\]/);
  const flagList = flags ? flags[1].split(',').map((item) => item.trim()) : [];
  if (flagList.includes('module') || flagList.includes('async')) {
    failures.push({ name, strict: false, error: new Error(`Unsupported flags: ${flagList.join(', ')}`) });
    continue;
  }
  const modes = flagList.includes('onlyStrict') ? [true] : flagList.includes('noStrict') ? [false] : [false, true];
  for (const strict of modes) {
    const result = spawnSync(process.execPath, [child, file, String(strict)], {
      encoding: 'utf8',
      timeout,
      env: { ...process.env, TEST262_TIMEOUT: String(timeout) },
    });
    if (result.status === 0) {
      executions += 1;
    } else {
      const error = new Error(result.stderr || result.stdout || result.error?.message || `exit ${result.status}`);
      failures.push({ name, strict, error });
      process.stderr.write(`FAIL ${name}${strict ? ' (strict)' : ''}: ${error.message}\n`);
    }
  }
}

process.stdout.write(`Test262 JSON.parse: ${executions} passed, ${failures.length} failed, ${files.length} files\n`);
if (failures.length > 0) process.exitCode = 1;
