import { getAddressEncoder, type KeyPairSigner } from '@solana/kit';
import { StudioError } from './errors';

const UPLOAD_URL = 'https://uploader.irys.xyz/tx/solana';
const GATEWAY_URL = 'https://gateway.irys.xyz';
const ED25519_SIGNATURE_TYPE = 2;
/** Irys stores uploads up to this size for free. Larger ones need a funded Irys balance. */
export const MAX_UPLOAD_BYTES = 100 * 1024;

type DeepHashChunk = Uint8Array | DeepHashChunk[];

/** Stores the data permanently on Irys as a signed ANS-104 data item and returns its URL. */
export async function uploadToIrys(
  signer: KeyPairSigner,
  data: Uint8Array,
  contentType: string
): Promise<string> {
  const response = await fetch(UPLOAD_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: await signDataItem(signer, data, contentType),
  });
  if (!response.ok) {
    throw new StudioError('COMMAND_FAILED', `The Irys upload failed: ${await response.text()}`);
  }
  const { id } = (await response.json()) as { id: string };
  return `${GATEWAY_URL}/${id}`;
}

export async function signDataItem(
  signer: KeyPairSigner,
  data: Uint8Array,
  contentType: string
): Promise<Uint8Array<ArrayBuffer>> {
  const owner = new Uint8Array(getAddressEncoder().encode(signer.address));
  const tags = encodeTags([['Content-Type', contentType]]);
  const empty = new Uint8Array();
  const message = await deepHash([
    utf8('dataitem'),
    utf8('1'),
    utf8(String(ED25519_SIGNATURE_TYPE)),
    owner,
    empty,
    empty,
    tags,
    data,
  ]);
  const signature = new Uint8Array(
    await crypto.subtle.sign('Ed25519', signer.keyPair.privateKey, message)
  );
  const noTarget = Uint8Array.of(0);
  const noAnchor = Uint8Array.of(0);
  return concat([
    littleEndian(ED25519_SIGNATURE_TYPE, 2),
    signature,
    owner,
    noTarget,
    noAnchor,
    littleEndian(1, 8),
    littleEndian(tags.length, 8),
    tags,
    data,
  ]);
}

/** Arweave's deep hash: a SHA-384 over the chunks and their lengths. */
async function deepHash(chunk: DeepHashChunk): Promise<Uint8Array<ArrayBuffer>> {
  if (chunk instanceof Uint8Array) {
    const tag = await sha384(utf8(`blob${chunk.length}`));
    return sha384(concat([tag, await sha384(chunk)]));
  }
  let hash = await sha384(utf8(`list${chunk.length}`));
  for (const item of chunk) {
    hash = await sha384(concat([hash, await deepHash(item)]));
  }
  return hash;
}

/** Avro encoding of an array of name and value pairs, for fewer than 64 pairs. */
function encodeTags(tags: [name: string, value: string][]): Uint8Array {
  const fields = tags.flat().flatMap((text) => [avroLong(utf8(text).length), utf8(text)]);
  return concat([avroLong(tags.length), ...fields, avroLong(0)]);
}

function avroLong(value: number): Uint8Array {
  const bytes: number[] = [];
  let zigzag = value * 2;
  while (zigzag >= 0x80) {
    bytes.push((zigzag % 0x80) + 0x80);
    zigzag = Math.floor(zigzag / 0x80);
  }
  return Uint8Array.of(...bytes, zigzag);
}

const utf8 = (text: string) => new TextEncoder().encode(text);

const sha384 = async (data: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest('SHA-384', new Uint8Array(data)));

function littleEndian(value: number, size: number): Uint8Array {
  return Uint8Array.from(
    { length: size },
    (_, index) => Math.floor(value / 2 ** (8 * index)) & 0xff
  );
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}
