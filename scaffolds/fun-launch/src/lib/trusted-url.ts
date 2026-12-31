/** The image cache of the market data API, and the bucket of this site. */
const TRUSTED_URLS = ['https://static.datapi.jup.ag', process.env.S3_PUBLIC_URL]
  .filter((url): url is string => Boolean(url))
  .map((url) => `${url.replace(/\/+$/, '')}/`);

/**
 * Token creators choose the URLs of their images and metadata, and loading one shows its server the
 * IP address of the visitor. A URL of any other host therefore counts as missing.
 */
export function trustedUrl(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) {
    return undefined;
  }
  const { href } = new URL(url);
  return TRUSTED_URLS.some((trusted) => href.startsWith(trusted)) ? href : undefined;
}
