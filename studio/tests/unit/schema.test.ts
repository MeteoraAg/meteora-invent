import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { amount } from '../../src/core/schema';

describe('decimal inputs', () => {
  it('take numbers that JavaScript prints with an exponent', () => {
    assert.equal(amount('').parse(0.0000001), '0.0000001');
    assert.equal(amount('').parse(1e21), '1000000000000000000000');
    assert.equal(amount('').parse('1.50'), '1.50');
    assert.throws(() => amount('').parse(-1));
  });
});
