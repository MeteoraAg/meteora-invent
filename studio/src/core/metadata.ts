import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { z } from 'zod';
import type { Context } from './context';
import { invalidInput } from './errors';
import { MAX_UPLOAD_BYTES, uploadToIrys } from './irys';
import { loadKeypair } from './keypair';

const IMAGE_TYPES: Record<string, string> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

/** Input fields of a token's metadata: an existing `uri`, or an `image` to build and upload one from. */
export const metadataFields = {
  name: z.string().min(1).max(32).meta({ description: 'Token name' }),
  symbol: z.string().min(1).max(10).meta({ description: 'Token symbol' }),
  uri: z.url().optional().meta({ description: 'URL of an existing metadata JSON file' }),
  image: z.string().optional().meta({
    description: 'Image URL, or an image file of up to 100 KiB to upload. Used without --uri',
  }),
  description: z.string().optional().meta({ description: 'Token description. Used without --uri' }),
  website: z.url().optional().meta({ description: 'Website URL. Used without --uri' }),
  twitter: z.url().optional().meta({ description: 'X profile URL. Used without --uri' }),
  telegram: z.url().optional().meta({ description: 'Telegram URL. Used without --uri' }),
};

type Metadata = z.output<z.ZodObject<typeof metadataFields>>;

const DRY_RUN_URI = `https://gateway.irys.xyz/${'1'.repeat(44)}`;

/** Returns the metadata URI. Uploads are permanent, so a dry run gets a placeholder of the same size. */
export async function resolveMetadataUri(context: Context, metadata: Metadata): Promise<string> {
  const { uri, image, name, symbol, description, website, twitter, telegram } = metadata;
  if (uri) {
    return uri;
  }
  if (!image) {
    throw invalidInput('Pass --uri with existing metadata, or --image to create it');
  }
  const imageFile = /^https?:\/\//.test(image) ? undefined : readImage(image);
  if (!context.settings.send) {
    return DRY_RUN_URI;
  }

  const signer = await loadKeypair(context.settings.keypairPath);
  let imageUrl = image;
  if (imageFile) {
    context.log(`Uploading ${basename(image)} to Irys`);
    imageUrl = await uploadToIrys(signer, imageFile.data, imageFile.contentType);
  }
  context.log('Uploading the metadata to Irys');
  const json = { name, symbol, description, image: imageUrl, website, twitter, telegram };
  return uploadToIrys(signer, new TextEncoder().encode(JSON.stringify(json)), 'application/json');
}

function readImage(path: string) {
  const contentType = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!contentType) {
    throw invalidInput(`${path} is not a ${Object.keys(IMAGE_TYPES).join(', ')} file`);
  }
  if (!existsSync(path)) {
    throw invalidInput(`Cannot read the image ${path}`);
  }
  if (statSync(path).size > MAX_UPLOAD_BYTES) {
    throw invalidInput(
      `${path} is larger than ${MAX_UPLOAD_BYTES / 1024} KiB. Resize it or pass a URL`
    );
  }
  return { data: new Uint8Array(readFileSync(path)), contentType };
}
