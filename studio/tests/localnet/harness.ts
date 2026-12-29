import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../../bin/studio.js', import.meta.url));

interface Output {
  // The result differs per command, so each test asserts on the fields it needs.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  result: any;
  transactions: {
    label: string;
    status: string;
    signature?: string;
    balanceChanges?: Record<string, string>;
  }[];
}

export interface Wallet {
  address: string;
  /** Runs a command with --send. Pass the input as in a config file. */
  run(command: string, input?: object): Promise<Output>;
  simulate(command: string, input?: object): Promise<Output>;
}

/** A new wallet with 100 SOL on the local validator. */
export async function createWallet(): Promise<Wallet> {
  const directory = mkdtempSync(join(tmpdir(), 'studio-'));
  const keypair = join(directory, 'keypair.json');

  const run = async (command: string, input: object, flags: string[]) => {
    const config = join(directory, 'config.json');
    writeFileSync(config, JSON.stringify({ [command]: input }));
    return execute([command, '--config', config, '--keypair', keypair, '--json', ...flags]);
  };
  const wallet = {
    address: '',
    run: (command: string, input = {}) => run(command, input, ['--send']),
    simulate: (command: string, input = {}) => run(command, input, []),
  };

  wallet.address = (await wallet.run('generate-keypair')).result.address;
  await wallet.run('airdrop-sol', { amount: '100' });
  return wallet;
}

function execute(args: string[]): Promise<Output> {
  // An empty PRIVATE_KEY keeps the key of studio/.env out of the tests.
  const env = { ...process.env, RPC_URL: 'localnet', PRIVATE_KEY: '' };
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [BIN, ...args], { env }, (_, stdout, stderr) => {
      const output = stdout ? JSON.parse(stdout) : { error: { message: stderr } };
      if (output.error) {
        reject(new Error(`${args[0]}: ${JSON.stringify(output.error, null, 2)}`));
      } else {
        resolve(output);
      }
    });
  });
}

export async function createToken(wallet: Wallet, symbol: string) {
  const { result } = await wallet.run('create-token', {
    name: symbol,
    symbol,
    uri: 'https://example.com/token.json',
    supply: '1000000000',
  });
  return result.mint as string;
}
