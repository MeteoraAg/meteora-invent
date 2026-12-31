import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createWallet, type Wallet } from '../harness';
import { balanceOf, createTokenWallet, startedSchedule } from './setup';

describe('lock escrows', () => {
  let creator: Wallet;
  let recipient: Wallet;
  let mint: string;
  let escrow: string;

  before(async () => {
    [{ wallet: creator, mint }, recipient] = await Promise.all([
      createTokenWallet(),
      createWallet(),
    ]);
  });

  it('locks exactly the amount, with the division remainder at the cliff', async () => {
    const { result } = await creator.run('lock-create-escrow', {
      mint,
      recipient: recipient.address,
      amount: '1000.000003',
      cliffAmount: '100',
      ...startedSchedule(),
      cancelBy: 'creator',
    });
    escrow = result.escrow;
    assert.equal(result.total, '1000.000003');
    assert.equal(result.amountPerPeriod, '225');
    assert.equal(result.cliffAmount, '100.000003');
    assert.equal(await balanceOf(creator, mint), '999998999.999997');
  });

  it('shows what has unlocked', async () => {
    const { result } = await recipient.run('lock-get-escrow', { escrow });
    assert.equal(result.status, 'vesting');
    assert.equal(result.claimable, '550.000003');
    assert.equal(result.locked, '450');
    assert.equal(result.cancelBy, 'creator');
    assert.equal(result.changeRecipientBy, 'neither');
    assert.equal(result.metadata, undefined);
  });

  it('lists the lock for its recipient and its creator', async () => {
    const received = await recipient.run('lock-list-escrows');
    assert.equal(received.result.escrows[0].escrow, escrow);
    const created = await creator.run('lock-list-escrows', { role: 'creator' });
    assert.equal(created.result.escrows[0].recipient, recipient.address);
    assert.equal(created.result.escrows[0].total, '1000.000003');
  });

  it('attaches metadata once', async () => {
    await creator.run('lock-create-escrow-metadata', { escrow, name: 'Team' });
    const { result } = await creator.run('lock-get-escrow', { escrow });
    assert.equal(result.metadata.name, 'Team');
    await assert.rejects(
      creator.run('lock-create-escrow-metadata', { escrow, name: 'Again' }),
      /already has metadata/
    );
  });

  it('claims part of the claimable amount, then the rest', async () => {
    await assert.rejects(creator.run('lock-claim', { escrow }), /can claim from this lock/);
    const part = await recipient.run('lock-claim', { escrow, amount: '50' });
    assert.equal(part.result.claimed, '50');
    const rest = await recipient.run('lock-claim', { escrow });
    assert.equal(rest.result.claimed, '500.000003');
    assert.equal(await balanceOf(recipient, mint), '550.000003');
    await assert.rejects(recipient.run('lock-claim', { escrow }), /nothing to claim/);
  });

  it('cancels the lock and returns the rest to the creator', async () => {
    const preview = await creator.simulate('lock-cancel-escrow', { escrow });
    assert.equal(preview.result.returnedToCreator, '450');
    const { result } = await creator.run('lock-cancel-escrow', { escrow });
    assert.equal(result.paidToRecipient, '0');
    assert.equal(result.returnedToCreator, '450');
    assert.equal(await balanceOf(creator, mint), '999999449.999997');
    const state = await creator.run('lock-get-escrow', { escrow });
    assert.equal(state.result.status, 'cancelled');
    assert.equal(state.result.locked, '0');
    await assert.rejects(creator.run('lock-cancel-escrow', { escrow }), /already cancelled/);
  });

  it('closes the cancelled lock', async () => {
    await creator.run('lock-close-escrow', { escrow });
    await assert.rejects(creator.run('lock-get-escrow', { escrow }), /No vesting escrow/);
  });
});
