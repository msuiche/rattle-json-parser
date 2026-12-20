'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parse } = require('../node');

test('wrapper contains no native JSON.parse call', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'node', 'index.js'), 'utf8');
  assert.doesNotMatch(source, /\bJSON\s*\.\s*parse\s*\(/);
});

test('primitives and exact number behavior', () => {
  assert.equal(parse('null'), null);
  assert.equal(parse('true'), true);
  assert.equal(parse('false'), false);
  assert.equal(parse('"hello"'), 'hello');
  assert(Object.is(parse('-0'), -0));
  assert(Object.is(parse('0'), 0));
  assert.equal(parse('1e400'), Infinity);
  assert.equal(parse('-1e400'), -Infinity);
  assert(Object.is(parse('-1e-4000'), -0));
  assert.equal(parse('2.2250738585072014e-308'), 2.2250738585072014e-308);
});

test('arrays, objects, duplicate keys, and __proto__', () => {
  assert.deepStrictEqual(parse('[1,2,3,null,true,false,"x"]'), [1, 2, 3, null, true, false, 'x']);
  assert.deepStrictEqual(parse('{"a":1,"a":2,"b":[3]}'), { a: 2, b: [3] });
  const value = parse('{"__proto__":{"polluted":true},"constructor":1}');
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal({}.polluted, undefined);
  assert.deepStrictEqual(value.__proto__, { polluted: true });
  assert.equal(Object.hasOwn(value, '__proto__'), true);
  assert.equal(value.constructor, 1);
});

test('string escapes and lone UTF-16 surrogates survive', () => {
  assert.equal(parse('"\\u0000\\b\\f\\n\\r\\t\\/\\\\\\\""'), '\0\b\f\n\r\t/\\"');
  const high = parse('"\\ud800"');
  const low = parse('"\\udfff"');
  assert.equal(high.length, 1);
  assert.equal(high.charCodeAt(0), 0xd800);
  assert.equal(low.charCodeAt(0), 0xdfff);
  assert.equal(parse('"\\ud800\\udc00"'), '𐀀');
  assert.equal(parse('"\\ud83d\\ude00"'), '😀');
});

test('valid deeply nested input uses no recursive parser or decoder', () => {
  const depth = 10000;
  const value = parse('['.repeat(depth) + '0' + ']'.repeat(depth));
  let current = value;
  for (let index = 0; index < depth; index += 1) {
    assert.equal(current.length, 1);
    current = current[0];
  }
  assert.equal(current, 0);
});

test('malformed inputs throw SyntaxError', () => {
  const invalid = [
    '', ' ', '+1', '.1', '01', '1.', '1e', '1e+', '--1', 'NaN', 'Infinity',
    '[', '[1', '[1,]', '[1 2]', '{', '{"a"}', '{"a":}', '{"a":1,}',
    '{a:1}', '{"a":1 "b":2}', '"unterminated', '"\n"', '"\\x00"',
    '"\\u123"', '"\\u12xz"', 'true false', 'nul', 'NULL',
  ];
  for (const input of invalid) {
    assert.throws(() => parse(input), SyntaxError, JSON.stringify(input));
  }
});

test('ToString and reviver source behavior', () => {
  const input = { toString: () => '{"n":1e2,"s":"x"}' };
  const calls = [];
  const result = parse(input, function (key, value, context) {
    calls.push([key, value, context.source]);
    if (key === 'n') return context.source;
    return value;
  });
  assert.deepStrictEqual(result, { n: '1e2', s: 'x' });
  assert.deepStrictEqual(calls.map((call) => call[0]), ['n', 's', '']);
  assert.equal(calls[2][2], undefined);
});

test('reviver deletion and root replacement', () => {
  assert.deepStrictEqual(parse('{"a":1,"b":2}', (key, value) => key === 'a' ? undefined : value), { b: 2 });
  assert.equal(parse('1', () => undefined), undefined);
  assert.equal(parse('1', () => 42), 42);

  let wrapper;
  assert.equal(parse('2', function () { wrapper = this; }), undefined);
  assert.deepStrictEqual(Object.getOwnPropertyNames(wrapper), ['']);
  assert.equal(wrapper[''], 2);
});

test('reviver snapshots array length before callbacks', () => {
  const result = parse('[1,2]', function (key, value) {
    if (key === '0') this.length = 0;
    if (key === '1') return 42;
    return value;
  });
  assert.deepStrictEqual(result, [1, 42]);

  const keys = [];
  parse('[1]', function (key, value) {
    keys.push(key);
    if (key === '0') this.push(2);
    return value;
  });
  assert.deepStrictEqual(keys, ['0', '']);
});

test('reviver uses intrinsic call, ToNumber, and nonthrowing false deletion', () => {
  function reviver(key, value) { return value; }
  reviver.call = null;
  assert.equal(parse('1', reviver), 1);

  const bigIntLength = function (key, value) {
    if (key === '0' && this.length === 2) {
      this[1] = new Proxy([], {
        get(target, property, receiver) {
          return property === 'length' ? 1n : Reflect.get(target, property, receiver);
        },
      });
    }
    return value;
  };
  assert.throws(() => parse('[0,[]]', bigIntLength), TypeError);

  const nonconfigurable = function (key, value) {
    if (key === '0') Object.defineProperty(this, '1', { configurable: false });
    if (key === '1') return undefined;
    return value;
  };
  assert.deepStrictEqual(parse('[1,2]', nonconfigurable), [1, 2]);
});

test('direct Symbol input has native error classification', () => {
  assert.throws(() => parse(Symbol('x')), TypeError);
});

test('decoder rejects a key without a value and invalid numbers', () => {
  const helper = path.join(__dirname, 'helpers', 'respond.js');
  const originalBinary = process.env.RATTLE_JSON_BIN;
  const originalResponse = process.env.RESPONSE_HEX;
  process.env.RATTLE_JSON_BIN = helper;
  try {
    process.env.RESPONSE_HEX = '00060802000000610007';
    assert.throws(() => parse('{"a":1}'), /invalid response/);
    process.env.RESPONSE_HEX = '00030000000003000000030000004e614e';
    assert.throws(() => parse('NaN'), /invalid response/);
    process.env.RESPONSE_HEX = '000300000000020000000100000030';
    assert.throws(() => parse('0'), /invalid response/);
    process.env.RESPONSE_HEX = '000400000000030000000100000061';
    assert.throws(() => parse('"x"'), /invalid response/);
    process.env.RESPONSE_HEX = '0006080100000061030000000001000000010000003107';
    assert.throws(() => parse('{"a":1}'), /invalid response/);
    process.env.RESPONSE_HEX = '01ff';
    assert.throws(() => parse('['), /invalid response/);
  } finally {
    if (originalBinary === undefined) delete process.env.RATTLE_JSON_BIN;
    else process.env.RATTLE_JSON_BIN = originalBinary;
    if (originalResponse === undefined) delete process.env.RESPONSE_HEX;
    else process.env.RESPONSE_HEX = originalResponse;
  }
});

test('native JSON.parse cannot be used as a fallback', () => {
  const modulePath = require.resolve('../node');
  const child = spawnSync(process.execPath, ['-e', `
    JSON.parse = () => { throw new Error('captured native fallback called'); };
    const { parse } = require(${JSON.stringify(modulePath)});
    const value = parse('{"safe":true}');
    if (value.safe !== true) process.exit(3);
    try { parse('[1,'); } catch (error) {
      if (error.name !== 'SyntaxError') process.exit(4);
      process.exit(0);
    }
    process.exit(5);
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);

  const originalBinary = process.env.RATTLE_JSON_BIN;
  process.env.RATTLE_JSON_BIN = '/definitely/not/a/rattle-json-parser';
  try {
    assert.throws(() => parse('{"safe":true}'), /Unable to execute/);
  } finally {
    if (originalBinary === undefined) delete process.env.RATTLE_JSON_BIN;
    else process.env.RATTLE_JSON_BIN = originalBinary;
  }
});
