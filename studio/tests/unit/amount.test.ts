import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toBaseUnits, toUiAmount } from '../../src/core/amount';

describe('amounts', () => {
  it('convert to base units without rounding', () => {
    assert.equal(toBaseUnits('123456789.123456789', 9), 123_456_789_123_456_789n);
    assert.equal(toBaseUnits('0.1', 6), 100_000n);
    assert.equal(toBaseUnits('5', 0), 5n);
  });

  it('reject more decimals than the token has', () => {
    assert.throws(() => toBaseUnits('0.1234567', 6), /more than the 6 decimals/);
  });

  it('convert back, without trailing zeros', () => {
    assert.equal(toUiAmount(1_500_000n, 6), '1.5');
    assert.equal(toUiAmount(1n, 9), '0.000000001');
    assert.equal(toUiAmount(-500_025_000n, 9), '-0.500025');
    assert.equal(toUiAmount(0n, 6), '0');
  });
});
