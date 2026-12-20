'use strict';

const { parse } = require('../node');

const document = JSON.stringify({
  id: 12345,
  name: 'rattle-json',
  enabled: true,
  values: Array.from({ length: 50 }, (_, index) => ({ index, text: `value-${index}` })),
});
const iterations = Number(process.env.BENCHMARK_ITERATIONS || 50);

function measure(label, operation) {
  operation();
  const started = process.hrtime.bigint();
  for (let index = 0; index < iterations; index += 1) operation();
  const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
  return { label, milliseconds: elapsed / iterations };
}

const native = measure('native JSON.parse', () => JSON.parse(document));
const isolated = measure('isolated Rattle parse', () => parse(document));
process.stdout.write(`${JSON.stringify({ node: process.version, bytes: document.length, iterations, native, isolated, ratio: isolated.milliseconds / native.milliseconds }, null, 2)}\n`);
