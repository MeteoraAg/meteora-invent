import { Button } from './button';

interface Props {
  message: string;
  detail?: string;
  onRetry: () => void;
}

export function QueryError({ message, detail, onRetry }: Props) {
  return (
    <div role="alert" className="border-t border-ink py-6">
      <p>{message}</p>
      {detail && <p className="mt-1 break-words text-muted">{detail}</p>}
      <Button variant="outline" onClick={onRetry} className="mt-4">
        Try again
      </Button>
    </div>
  );
}
