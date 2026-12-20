'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { parse } = require('../node');

const root = path.resolve(process.argv[2] || process.env.JSON_TEST_SUITE || '');
const directory = path.join(root, 'test_parsing');
const files = fs.readdirSync(directory).filter((name) => name.endsWith('.json')).sort();
let accepted = 0;
let rejected = 0;
let implementationDefined = 0;

for (const name of files) {
  const text = fs.readFileSync(path.join(directory, name), 'utf8');
  let nativeValue;
  let nativeError = false;
  try { nativeValue = JSON.parse(text); } catch { nativeError = true; }

  let actualValue;
  let actualError;
  try { actualValue = parse(text); } catch (error) { actualError = error; }

  if (name.startsWith('y_')) {
    assert.ifError(actualError, `${name} must be accepted`);
    assert.deepStrictEqual(actualValue, nativeValue, `${name} value mismatch`);
    accepted += 1;
  } else if (name.startsWith('n_')) {
    assert(actualError instanceof SyntaxError, `${name} must reject with SyntaxError`);
    rejected += 1;
  } else if (name.startsWith('i_')) {
    assert.equal(Boolean(actualError), nativeError, `${name} acceptance differs from ECMAScript`);
    if (nativeError) assert(actualError instanceof SyntaxError, `${name} wrong error class`);
    else assert.deepStrictEqual(actualValue, nativeValue, `${name} value mismatch`);
    implementationDefined += 1;
  }
}

process.stdout.write(`JSONTestSuite: ${accepted} required-accept, ${rejected} required-reject, ${implementationDefined} implementation-defined\n`);
