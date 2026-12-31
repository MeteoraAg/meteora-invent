import { METAPLEX_PROGRAM_ID } from '@meteora-ag/dynamic-bonding-curve-sdk';
import {
  addDecoderSizePrefix,
  fetchEncodedAccount,
  fixDecoderSize,
  getAddressEncoder,
  getBytesDecoder,
  getProgramDerivedAddress,
  getStructDecoder,
  getU32Decoder,
  getUtf8Decoder,
  unwrapOption,
  type Address,
} from '@solana/kit';
import { fetchMint } from '@solana-program/token-2022';
import { z } from 'zod';
import { client } from './client';
import { trustedUrl } from './trusted-url';

const string = () => addDecoderSizePrefix(getUtf8Decoder(), getU32Decoder());

const metadataDecoder = getStructDecoder([
  // Key, update authority and mint
  ['header', fixDecoderSize(getBytesDecoder(), 65)],
  ['name', string()],
  ['symbol', string()],
  ['uri', string()],
]);

// Anyone can write this file, so values of the wrong type count as missing.
const text = z.string().optional().catch(undefined);

const jsonSchema = z.object({
  image: text.transform((url) => trustedUrl(url)),
  description: text,
  website: text,
  twitter: text,
  telegram: text,
});

export interface TokenInfo extends Partial<z.infer<typeof jsonSchema>> {
  mint: string;
  name: string;
  symbol: string;
}

/** Reads a token from the chain, for the seconds after a launch in which no indexer knows it. */
export async function fetchTokenInfo(mint: Address): Promise<TokenInfo> {
  const { name, symbol, uri } = await fetchOnChainMetadata(mint);
  const url = trustedUrl(uri);
  const json =
    url &&
    (await fetch(url)
      .then((response) => response.json())
      .catch(() => null));
  return { ...jsonSchema.safeParse(json).data, mint, name, symbol };
}

async function fetchOnChainMetadata(mint: Address) {
  const { data } = await fetchMint(client.rpc, mint);
  const extension = unwrapOption(data.extensions)?.find(
    (candidate) => candidate.__kind === 'TokenMetadata'
  );
  if (extension) {
    return extension;
  }
  const [metadata] = await getProgramDerivedAddress({
    programAddress: METAPLEX_PROGRAM_ID,
    seeds: [
      'metadata',
      getAddressEncoder().encode(METAPLEX_PROGRAM_ID),
      getAddressEncoder().encode(mint),
    ],
  });
  const account = await fetchEncodedAccount(client.rpc, metadata);
  if (!account.exists) {
    throw new Error('The token has no metadata');
  }
  const { name, symbol, uri } = metadataDecoder.decode(account.data);
  return { name: trimPadding(name), symbol: trimPadding(symbol), uri: trimPadding(uri) };
}

const trimPadding = (value: string) => value.replace(/\0+$/, '');
