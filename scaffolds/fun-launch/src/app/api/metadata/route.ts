import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { IMAGE_EXTENSIONS, launchSchema, MAX_IMAGE_BYTES } from '@/lib/launch';
import { store, StorageNotConfiguredError } from '@/lib/storage';

const MAX_BODY_BYTES = MAX_IMAGE_BYTES + 16 * 1024;

/** Stores the image and the metadata JSON of a new token and returns the URI to launch it with. */
export async function POST(request: Request) {
  if (Number(request.headers.get('content-length') ?? Infinity) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: 'The image is larger than 2 MB' }, { status: 413 });
  }
  const form = await request.formData();
  const result = launchSchema.safeParse(Object.fromEntries(form));
  if (!result.success) {
    return NextResponse.json({ error: result.error.issues[0]!.message }, { status: 400 });
  }

  const { image, ...fields } = result.data;
  const id = randomUUID();
  try {
    const imageUrl = await store(
      `images/${id}.${IMAGE_EXTENSIONS[image.type]}`,
      new Uint8Array(await image.arrayBuffer()),
      image.type
    );
    const metadata = Object.entries({ ...fields, image: imageUrl }).filter(([, value]) => value);
    const uri = await store(
      `metadata/${id}.json`,
      JSON.stringify(Object.fromEntries(metadata)),
      'application/json'
    );
    return NextResponse.json({ uri });
  } catch (error) {
    if (error instanceof StorageNotConfiguredError) {
      return NextResponse.json({ error: error.message }, { status: 501 });
    }
    console.error('Storing token metadata failed', error);
    return NextResponse.json({ error: 'Storing the metadata failed, try again' }, { status: 502 });
  }
}
