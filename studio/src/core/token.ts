import {
  AccountRole,
  addEncoderSizePrefix,
  address,
  getAddressEncoder,
  getBooleanEncoder,
  getProgramDerivedAddress,
  getStructEncoder,
  getU16Encoder,
  getU32Encoder,
  getU8Encoder,
  getUtf8Encoder,
  type Address,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';
import { getCreateAccountInstruction, SYSTEM_PROGRAM_ADDRESS } from '@solana-program/system';
import {
  AuthorityType,
  fetchAllMint,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  getMintToCheckedInstruction,
  getSetAuthorityInstruction,
} from '@solana-program/token-2022';
import type { Context } from './context';

export const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const NATIVE_MINT = address('So11111111111111111111111111111111111111112');
export const SOL_DECIMALS = 9;
const METADATA_PROGRAM = address('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
const MINT_SIZE = 82n;
const CREATE_METADATA_ACCOUNT_V3 = 33;

export interface MintInfo {
  address: Address;
  decimals: number;
  tokenProgram: Address;
}

export async function fetchMints<const Mints extends readonly Address[]>(
  { rpc }: Context,
  mints: Mints
): Promise<{ [Index in keyof Mints]: MintInfo }> {
  const accounts = await fetchAllMint(rpc, [...mints]);
  return accounts.map(({ address: mint, data, programAddress }) => ({
    address: mint,
    decimals: data.decimals,
    tokenProgram: programAddress,
  })) as { [Index in keyof Mints]: MintInfo };
}

export async function fetchDecimals<const Mints extends readonly Address[]>(
  context: Context,
  mints: Mints
): Promise<{ [Index in keyof Mints]: number }> {
  const infos = await fetchMints(context, mints);
  return infos.map(({ decimals }) => decimals) as { [Index in keyof Mints]: number };
}

export interface CreateTokenParams {
  mint: TransactionSigner;
  owner: TransactionSigner;
  decimals: number;
  supply: bigint;
  name: string;
  symbol: string;
  uri: string;
  mintAuthority: Address | null;
  freezeAuthority: Address | null;
  updateAuthority: Address | null;
}

/** Creates an SPL token with Metaplex metadata and mints the whole supply to `owner`. */
export async function getCreateTokenInstructions(
  { rpc }: Context,
  params: CreateTokenParams
): Promise<Instruction[]> {
  const { mint, owner, decimals, supply, mintAuthority, freezeAuthority } = params;
  const [ata] = await findAssociatedTokenPda({
    owner: owner.address,
    mint: mint.address,
    tokenProgram: TOKEN_PROGRAM,
  });
  const config = { programAddress: TOKEN_PROGRAM };
  return [
    getCreateAccountInstruction({
      payer: owner,
      newAccount: mint,
      lamports: await rpc.getMinimumBalanceForRentExemption(MINT_SIZE).send(),
      space: MINT_SIZE,
      programAddress: TOKEN_PROGRAM,
    }),
    getInitializeMint2Instruction(
      { mint: mint.address, decimals, mintAuthority: owner.address, freezeAuthority },
      config
    ),
    await getCreateMetadataInstruction(params),
    getCreateAssociatedTokenIdempotentInstruction({
      payer: owner,
      ata,
      owner: owner.address,
      mint: mint.address,
      tokenProgram: TOKEN_PROGRAM,
    }),
    getMintToCheckedInstruction(
      { mint: mint.address, token: ata, mintAuthority: owner, amount: supply, decimals },
      config
    ),
    ...(mintAuthority === owner.address
      ? []
      : [
          getSetAuthorityInstruction(
            {
              owned: mint.address,
              owner,
              authorityType: AuthorityType.MintTokens,
              newAuthority: mintAuthority,
            },
            config
          ),
        ]),
  ];
}

const metadataEncoder = getStructEncoder([
  ['discriminator', getU8Encoder()],
  ['name', addEncoderSizePrefix(getUtf8Encoder(), getU32Encoder())],
  ['symbol', addEncoderSizePrefix(getUtf8Encoder(), getU32Encoder())],
  ['uri', addEncoderSizePrefix(getUtf8Encoder(), getU32Encoder())],
  ['sellerFeeBasisPoints', getU16Encoder()],
  ['hasCreators', getBooleanEncoder()],
  ['hasCollection', getBooleanEncoder()],
  ['hasUses', getBooleanEncoder()],
  ['isMutable', getBooleanEncoder()],
  ['hasCollectionDetails', getBooleanEncoder()],
]);

async function getCreateMetadataInstruction({
  mint,
  owner,
  name,
  symbol,
  uri,
  updateAuthority,
}: CreateTokenParams): Promise<Instruction> {
  const encoder = getAddressEncoder();
  const [metadata] = await getProgramDerivedAddress({
    programAddress: METADATA_PROGRAM,
    seeds: ['metadata', encoder.encode(METADATA_PROGRAM), encoder.encode(mint.address)],
  });
  return {
    programAddress: METADATA_PROGRAM,
    accounts: [
      { address: metadata, role: AccountRole.WRITABLE },
      { address: mint.address, role: AccountRole.READONLY },
      { address: owner.address, role: AccountRole.READONLY_SIGNER, signer: owner },
      { address: owner.address, role: AccountRole.WRITABLE_SIGNER, signer: owner },
      { address: updateAuthority ?? SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: metadataEncoder.encode({
      discriminator: CREATE_METADATA_ACCOUNT_V3,
      name,
      symbol,
      uri,
      sellerFeeBasisPoints: 0,
      hasCreators: false,
      hasCollection: false,
      hasUses: false,
      isMutable: updateAuthority !== null,
      hasCollectionDetails: false,
    }),
  } as Instruction;
}
