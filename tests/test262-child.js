'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parse } = require('../node');

const file = process.argv[2];
const strict = process.argv[3] === 'true';
const test262Root = path.resolve(process.argv[4] || file.split(`${path.sep}test${path.sep}built-ins${path.sep}`)[0]);
const harnessDirectory = path.join(test262Root, 'harness');
const timeout = Number(process.env.TEST262_TIMEOUT || 120000);
const source = fs.readFileSync(file, 'utf8');

function metadata() {
  const block = source.match(/\/\*---([\s\S]*?)---\*\//);
  if (!block) return {};
  const includes = block[1].match(/includes:\s*\[([^\]]*)\]/);
  const negative = block[1].match(/negative:\s*\n\s*phase:\s*(\w+)\s*\n\s*type:\s*(\w+)/);
  return {
    includes: includes ? includes[1].split(',').map((item) => item.trim()).filter(Boolean) : [],
    negative: negative ? { phase: negative[1], type: negative[2] } : null,
  };
}

const details = metadata();
global.JSON.parse = parse;
for (const name of ['sta.js', 'assert.js', ...details.includes]) {
  vm.runInThisContext(fs.readFileSync(path.join(harnessDirectory, name), 'utf8'), {
    filename: path.join(harnessDirectory, name),
    timeout,
  });
}

let thrown = null;
try {
  vm.runInThisContext((strict ? "'use strict';\n" : '') + source, { filename: file, timeout });
} catch (error) {
  thrown = error;
}

if (details.negative) {
  if (!thrown || thrown.name !== details.negative.type) {
    throw new Error(`Expected ${details.negative.type}, got ${thrown || 'no exception'}`);
  }
} else if (thrown) {
  throw thrown;
}
