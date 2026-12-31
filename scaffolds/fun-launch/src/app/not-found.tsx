import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="py-24">
      <h1 className="text-display text-3xl">There is nothing here</h1>
      <p className="mt-3 text-muted">
        Check the address, or go back to{' '}
        <Link href="/" className="text-ink underline">
          the board
        </Link>
        .
      </p>
    </div>
  );
}
