'use strict';

const assert = require('node:assert/strict');
const { parse } = require('../node');

let seed = 0x143945;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
}
function integer(limit) {
  return Math.floor(random() * limit);
}

function randomString() {
  const alphabet = ['a', 'Z', '0', ' ', '\n', '\t', '"', '\\', '😀', '\ud800', '\udfff', '\0'];
  let value = '';
  const length = integer(12);
  for (let index = 0; index < length; index += 1) value += alphabet[integer(alphabet.length)];
  return value;
}

function randomValue(depth = 0) {
  const kinds = depth > 4 ? 5 : 7;
  switch (integer(kinds)) {
    case 0: return null;
    case 1: return random() < 0.5;
    case 2: return (random() - 0.5) * 10 ** (integer(600) - 300);
    case 3: return integer(2) === 0 ? 0 : -0;
    case 4: return randomString();
    case 5: {
      const value = [];
      for (let index = 0, length = integer(6); index < length; index += 1) value.push(randomValue(depth + 1));
      return value;
    }
    default: {
      const value = {};
      for (let index = 0, length = integer(6); index < length; index += 1) {
        const key = integer(5) === 0 ? '__proto__' : randomString();
        Object.defineProperty(value, key, {
          value: randomValue(depth + 1), writable: true, enumerable: true, configurable: true,
        });
      }
      return value;
    }
  }
}

const iterations = Number(process.env.FUZZ_ITERATIONS || 100);
let validChecked = 0;
let invalidChecked = 0;

function checkAgainstNative(text) {
  let expected;
  let actual;
  let expectedError = false;
  let actualError;
  try { expected = JSON.parse(text); } catch { expectedError = true; }
  try { actual = parse(text); } catch (error) { actualError = error; }
  assert.equal(Boolean(actualError), expectedError, `acceptance mismatch for ${JSON.stringify(text)}`);
  if (expectedError) {
    assert(actualError instanceof SyntaxError, `wrong error for ${JSON.stringify(text)}: ${actualError}`);
  } else {
    assert.deepStrictEqual(actual, expected);
  }
  invalidChecked += 1;
}

for (let index = 0; index < iterations; index += 1) {
  const value = randomValue();
  const text = JSON.stringify(value);
  assert.deepStrictEqual(parse(text), JSON.parse(text), `valid case ${index}: ${text}`);
  validChecked += 1;

  if (text.length > 1) {
    const at = integer(text.length);
    const inserted = ['[', ']', ',', ':', 'x', '\n'][integer(6)];
    checkAgainstNative(text.slice(0, at) + inserted + text.slice(at + 1));
    checkAgainstNative(text.slice(0, at) + inserted + text.slice(at));
    checkAgainstNative(text.slice(0, at) + text.slice(at + 1));
    checkAgainstNative(text.slice(0, at));
  }
}

for (let index = 0; index < iterations; index += 1) {
  const alphabet = '-+0123456789.eE';
  let text = '';
  for (let length = 1 + integer(40); length > 0; length -= 1) {
    text += alphabet[integer(alphabet.length)];
  }
  checkAgainstNative(text);
}
for (const depth of [100, 1000]) {
  checkAgainstNative('[1,\n'.repeat(depth) + '1]');
}

const numbers = [
  '5e-324', '2.2250738585072014e-308', '1.7976931348623157e308',
  '1.7976931348623159e308', '9007199254740991', '9007199254740992',
  '9007199254740993', '0.999999999999999999999999999999',
  '1.00000000000000011102230246251565404236316680908203125',
  '1.00000000000000011102230246251565404236316680908203126',
  '1e-4000', '-1e-4000', '1e4000', '-0', '0.0000000000000000000000001',
];
for (const number of numbers) {
  assert(Object.is(parse(number), JSON.parse(number)), `number mismatch: ${number}`);
}

process.stdout.write(`differential cases: ${validChecked} valid, ${invalidChecked} mutated, ${numbers.length} numeric edges\n`);
