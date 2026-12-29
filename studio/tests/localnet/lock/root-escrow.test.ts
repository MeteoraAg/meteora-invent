import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { createWallet, type Wallet } from '../harness';
import { balanceOf, createTokenWallet, startedSchedule } from './setup';

describe('lock root escrows', () => {
  const directory = mkdtempSync(join(tmpdir(), 'studio-lock-'));
  const recipients = join(directory, 'recipients.csv');
  const proofs = join(directory, 'proofs.json');
  let creator: Wallet;
  let first: Wallet;
  let second: Wallet;
  let mint: string;
  let rootEscrow: string;

  before(async () => {
    const [token, ...others] = await Promise.all([
      createTokenWallet(),
      createWallet(),
      createWallet(),
    ]);
    ({ wallet: creator, mint } = token);
    [first, second] = others;
    writeFileSync(
      recipients,
      `recipient,amount,cliffAmount\n${first.address},100,20\n${second.address},7,\n`
    );
  });

  it('writes the proofs of the recipients only when it sends', async () => {
    const input = { mint, recipients, output: proofs, ...startedSchedule() };
    const preview = await creator.simulate('lock-create-root-escrow', input);
    assert.equal(preview.result.proofs, undefined);
    const { result } = await creator.run('lock-create-root-escrow', input);
    rootEscrow = result.rootEscrow;
    assert.equal(result.total, '107');
    assert.equal(result.proofs, proofs);
    await assert.rejects(creator.run('lock-create-root-escrow', input), /Pass another --output/);
  });

  it('is funded in parts', async () => {
    const part = await creator.run('lock-fund-root-escrow', { rootEscrow, amount: '40' });
    assert.equal(part.result.totalFunded, '40');
    const rest = await creator.run('lock-fund-root-escrow', { rootEscrow });
    assert.equal(rest.result.deposited, '67');
    await assert.rejects(creator.run('lock-fund-root-escrow', { rootEscrow }), /fully funded/);
  });

  it('opens the lock of each recipient, who claims from it', async () => {
    const own = await first.run('lock-create-escrow-from-root', { proofs });
    assert.equal(own.result.total, '100');
    assert.equal(own.result.cliffAmount, '20');
    const { result } = await first.run('lock-claim', { escrow: own.result.escrow });
    assert.equal(result.claimed, '60');
    assert.equal(await balanceOf(first, mint), '60');
    await assert.rejects(first.run('lock-create-escrow-from-root', { proofs }), /already open/);

    const other = await creator.run('lock-create-escrow-from-root', {
      proofs,
      recipient: second.address,
    });
    assert.equal(other.result.total, '7');
    await assert.rejects(creator.run('lock-create-escrow-from-root', { proofs }), /has no lock/);
  });

  it('reports the funding and the opened locks', async () => {
    const { result } = await creator.run('lock-get-root-escrow', { rootEscrow });
    assert.equal(result.funded, '107');
    assert.equal(result.distributed, '107');
    assert.equal(result.recipients, 2);
    assert.equal(result.openedLocks, 2);
    assert.equal(result.creator, creator.address);
  });
});
