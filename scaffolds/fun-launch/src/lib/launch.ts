import { z } from 'zod';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const link = z.union([
  z.literal(''),
  z.url({ protocol: /^https$/, error: 'Enter a link that starts with https://' }),
]);

/** The token metadata program limits bytes, not characters. */
const fitsInBytes = (limit: number) => (value: string) =>
  new TextEncoder().encode(value).length <= limit;

/** What the launch form submits and the metadata route accepts. */
export const launchSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a name')
    .refine(fitsInBytes(32), 'Use at most 32 characters. An emoji counts as more than one'),
  symbol: z
    .string()
    .trim()
    .min(1, 'Enter a ticker')
    .refine(fitsInBytes(10), 'Use at most 10 characters. An emoji counts as more than one'),
  description: z.string().trim().max(500, 'Use at most 500 characters'),
  website: link,
  twitter: link,
  telegram: link,
  image: z
    .instanceof(File, { error: 'Choose an image' })
    .refine(({ type }) => type in IMAGE_EXTENSIONS, 'Use a PNG, JPG, WebP or GIF file')
    .refine(({ size }) => size <= MAX_IMAGE_BYTES, 'Use an image of at most 2 MB'),
});

export type LaunchField = keyof z.output<typeof launchSchema>;
