'use strict';

const { spawnSync } = require('node:child_process');
const { constants: bufferConstants } = require('node:buffer');
const path = require('node:path');

const TAG_NULL = 0;
const TAG_FALSE = 1;
const TAG_TRUE = 2;
const TAG_NUMBER = 3;
const TAG_STRING = 4;
const TAG_ARRAY = 5;
const TAG_OBJECT = 6;
const TAG_END = 7;
const TAG_KEY = 8;

const DEFAULT_BINARY = path.resolve(__dirname, '..', 'dist', 'rattle_json');

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 1;
  }

  take(length) {
    if (!Number.isSafeInteger(length) || length < 0 || this.offset + length > this.bytes.length) {
      throw new Error('Rattle parser produced a truncated response');
    }
    const start = this.offset;
    this.offset += length;
    return start;
  }

  byte() {
    return this.bytes[this.take(1)];
  }

  u32() {
    return this.bytes.readUInt32LE(this.take(4));
  }

  text(length, encoding) {
    if (encoding === 'utf16le' && length % 2 !== 0) throw protocolError();
    const start = this.take(length);
    return this.bytes.toString(encoding, start, start + length);
  }
}

function protocolError() {
  return new Error('Rattle parser produced an invalid response');
}

function decode(bytes, inputLength) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 2 || bytes[0] !== 0) {
    throw protocolError();
  }

  const reader = new Reader(bytes);
  const records = new WeakMap();
  const stack = [];
  let root;
  let rootRecord;
  let hasRoot = false;

  function attach(frame, value, start, end) {
    const record = { value, start, end };
    if (!frame) {
      if (hasRoot) throw protocolError();
      root = value;
      rootRecord = record;
      hasRoot = true;
      return;
    }

    let key;
    if (frame.kind === TAG_ARRAY) {
      key = String(frame.nextIndex);
      frame.nextIndex += 1;
    } else {
      key = frame.pendingKey;
      frame.pendingKey = null;
    }
    if (key === null) throw protocolError();

    Object.defineProperty(frame.value, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    records.get(frame.value).set(key, record);
  }

  while (reader.offset < bytes.length) {
    const frame = stack.length === 0 ? null : stack[stack.length - 1];

    if (frame && reader.bytes[reader.offset] === TAG_END) {
      if (frame.kind === TAG_OBJECT && frame.pendingKey !== null) throw protocolError();
      reader.offset += 1;
      stack.pop();
      continue;
    }

    if (frame && frame.kind === TAG_OBJECT && frame.pendingKey === null) {
      if (reader.byte() !== TAG_KEY) throw protocolError();
      frame.pendingKey = reader.text(reader.u32(), 'utf16le');
      continue;
    }

    if (!frame && hasRoot) throw protocolError();

    const tag = reader.byte();
    if (tag === TAG_ARRAY || tag === TAG_OBJECT) {
      const value = tag === TAG_ARRAY ? [] : {};
      records.set(value, new Map());
      attach(frame, value, undefined, undefined);
      stack.push({ kind: tag, value, nextIndex: 0, pendingKey: null });
      continue;
    }

    const start = reader.u32();
    const end = reader.u32();
    if (start > end || end > inputLength) throw protocolError();
    let value;
    switch (tag) {
      case TAG_NULL:
        value = null;
        break;
      case TAG_FALSE:
        value = false;
        break;
      case TAG_TRUE:
        value = true;
        break;
      case TAG_NUMBER: {
        const source = reader.text(reader.u32(), 'ascii');
        if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(source) ||
            source.length !== end - start) {
          throw protocolError();
        }
        value = Number(source);
        break;
      }
      case TAG_STRING:
        value = reader.text(reader.u32(), 'utf16le');
        break;
      default:
        throw protocolError();
    }
    attach(frame, value, start, end);
  }

  if (!hasRoot || stack.length !== 0 || reader.offset !== bytes.length) {
    throw protocolError();
  }
  return { value: root, records, rootRecord };
}

function toLength(value) {
  const number = +value;
  if (Number.isNaN(number) || number <= 0) return 0;
  if (number === Infinity) return Number.MAX_SAFE_INTEGER;
  return Math.min(Math.trunc(number), Number.MAX_SAFE_INTEGER);
}

function applyReviver(parsed, text, reviver) {
  const root = {};
  Object.defineProperty(root, '', {
    value: parsed.value,
    writable: true,
    enumerable: true,
    configurable: true,
  });

  function applyReplacement(holder, key, replacement) {
    if (replacement === undefined) {
      Reflect.deleteProperty(holder, key);
    } else {
      Reflect.defineProperty(holder, key, {
        value: replacement,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
  }

  function internalize(holder, key, rootRecord) {
    const value = holder[key];
    if (value !== null && typeof value === 'object') {
      if (Array.isArray(value)) {
        const length = toLength(value.length);
        for (let index = 0; index < length; index += 1) {
          const childKey = String(index);
          applyReplacement(value, childKey, internalize(value, childKey));
        }
      } else {
        for (const childKey of Object.keys(value)) {
          applyReplacement(value, childKey, internalize(value, childKey));
        }
      }
    }

    const record = rootRecord || parsed.records.get(holder)?.get(key);
    const primitive = value === null || (typeof value !== 'object' && typeof value !== 'function');
    const context = {};
    if (record && primitive && Object.is(value, record.value) &&
        Number.isInteger(record.start) && Number.isInteger(record.end)) {
      Object.defineProperty(context, 'source', {
        value: text.slice(record.start, record.end),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }

    return Reflect.apply(reviver, holder, [key, value, context]);
  }

  return internalize(root, '', parsed.rootRecord);
}

const parse = (text, reviver) => {
  if (typeof text === 'symbol') {
    throw new TypeError('Cannot convert a Symbol value to a string');
  }
  const jsonText = String(text);
  const binary = process.env.RATTLE_JSON_BIN || DEFAULT_BINARY;
  const child = spawnSync(binary, [], {
    input: Buffer.from(jsonText, 'utf16le'),
    encoding: null,
    maxBuffer: bufferConstants.MAX_LENGTH,
    shell: false,
    windowsHide: true,
  });

  if (child.error) {
    throw new Error(`Unable to execute the Rattle JSON parser: ${child.error.message}`, {
      cause: child.error,
    });
  }
  if (child.status !== 0) {
    throw new Error(`Rattle JSON parser exited with status ${child.status}; refusing native fallback`);
  }
  if (!Buffer.isBuffer(child.stdout) || child.stdout.length === 0) {
    throw new Error('Rattle JSON parser returned no response; refusing native fallback');
  }
  if (child.stdout[0] === 1) {
    if (child.stdout.length !== 1) throw protocolError();
    throw new SyntaxError('Unexpected token or end of JSON input');
  }
  if (child.stdout[0] !== 0) {
    throw new Error('Rattle JSON parser returned an unknown status; refusing native fallback');
  }

  const parsed = decode(child.stdout, jsonText.length);
  return typeof reviver === 'function' ? applyReviver(parsed, jsonText, reviver) : parsed.value;
};

module.exports = { parse };
