import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createWallet, type Wallet } from '../harness';
import { createTokenWallet, now } from './setup';

describe('lock recipient changes', () => {
  let creator: Wallet;
  let recipient: Wallet;
  let next: Wallet;
  let escrow: string;

  before(async () => {
    const [{ wallet, mint }, ...others] = await Promise.all([
      createTokenWallet(),
      createWallet(),
      createWallet(),
    ]);
    creator = wallet;
    [recipient, next] = others;
    const { result } = await creator.run('lock-create-escrow', {
      mint,
      recipient: recipient.address,
      amount: '10',
      cliffTime: now() + 86_400,
      changeRecipientBy: 'recipient',
    });
    escrow = result.escrow;
  });

  it('is locked until the cliff', async () => {
    const { result } = await recipient.run('lock-get-escrow', { escrow });
    assert.equal(result.status, 'locked');
    assert.equal(result.claimable, '0');
    assert.equal(result.locked, '10');
  });

  it('moves the lock and its email to the new recipient', async () => {
    const move = { escrow, recipient: next.address, recipientEmail: 'next@example.com' };
    await assert.rejects(recipient.run('lock-update-recipient', move), /has no metadata/);
    await creator.run('lock-create-escrow-metadata', { escrow, name: 'Grant' });
    await assert.rejects(creator.run('lock-update-recipient', move), /NotPermitToDoThisAction/);
    await recipient.run('lock-update-recipient', move);
    const { result } = await next.run('lock-get-escrow', { escrow });
    assert.equal(result.recipient, next.address);
    assert.equal(result.metadata.recipientEmail, 'next@example.com');
  });
});
