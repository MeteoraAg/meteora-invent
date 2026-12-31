'use client';

import { generateKeyPairSigner, type Address } from '@solana/kit';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { toast } from 'sonner';
import { parseAmount } from '@/lib/amount';
import { describeLoadError, describeSendError } from '@/lib/errors';
import { IMAGE_EXTENSIONS, launchSchema, type LaunchField } from '@/lib/launch';
import { dbc } from '@/lib/market';
import { useLaunchConfig } from '@/lib/queries';
import { send } from '@/lib/send';
import { POOL_CONFIG } from '@/lib/site';
import { useWallet } from '@/lib/use-wallet';
import { Button } from './button';
import { Terms } from './launch-terms';
import { QueryError } from './query-error';
import { TokenMark } from './token-mark';
import { ConnectWallet } from './wallet-button';

const EMPTY = { name: '', symbol: '', description: '', website: '', twitter: '', telegram: '' };

type Errors = Partial<Record<LaunchField | 'firstBuy', string>>;

export function LaunchForm() {
  const router = useRouter();
  const { wallet } = useWallet();
  const { data: launch, error: configError, refetch } = useLaunchConfig(POOL_CONFIG);
  const [fields, setFields] = useState(EMPTY);
  const [image, setImage] = useState<{ file: File; preview: string }>();
  const [firstBuy, setFirstBuy] = useState('');
  const [errors, setErrors] = useState<Errors>({});

  const clearError = (name: keyof Errors) =>
    setErrors((current) => ({ ...current, [name]: undefined }));

  const selectImage = (file: File | undefined) => {
    clearError('image');
    if (image) {
      URL.revokeObjectURL(image.preview);
    }
    setImage(file && { file, preview: URL.createObjectURL(file) });
  };

  const create = useMutation({
    mutationFn: async (): Promise<Address | null> => {
      const result = launchSchema.safeParse({ ...fields, image: image?.file });
      const buyAmount = firstBuy ? parseAmount(firstBuy, launch!.quoteDecimals) : 0n;
      const found: Errors = {};
      for (const { path, message } of result.error?.issues ?? []) {
        found[path[0] as LaunchField] ??= message;
      }
      if (buyAmount === null) {
        found.firstBuy = 'Enter an amount, or leave it empty';
      }
      setErrors(found);
      if (!result.success || buyAmount === null) {
        return null;
      }
      if (!wallet?.signer) {
        throw new Error('This wallet cannot sign transactions');
      }

      const uri = await uploadMetadata({ ...fields, image: result.data.image });
      const mint = await generateKeyPairSigner();
      const creator = wallet.signer;
      const { instructions } = await dbc.creator.createPoolWithFirstBuy({
        createPoolParam: {
          baseMint: mint,
          config: launch!.address,
          name: result.data.name,
          symbol: result.data.symbol,
          uri,
          payer: creator,
          poolCreator: creator,
        },
        // The buy lands in the transaction that creates the pool, so no trade can come before it.
        firstBuyParam: {
          buyer: creator,
          buyAmount,
          minimumAmountOut: 1n,
          referralTokenAccount: null,
        },
      });
      await send(instructions);
      return mint.address;
    },
    onSuccess: (mint) => {
      if (mint) {
        router.push(`/token/${mint}`);
      }
    },
    onError: (error) => toast.error(describeSendError(error)),
  });

  if (!POOL_CONFIG) {
    return <MissingConfig />;
  }
  if (configError) {
    return (
      <div className="pt-8">
        <QueryError
          message="The launch config of this site did not load."
          detail={describeLoadError(configError)}
          onRetry={refetch}
        />
      </div>
    );
  }

  const field = (name: keyof typeof EMPTY) => ({
    value: fields[name],
    error: errors[name],
    onChange: (value: string) => {
      setFields((current) => ({ ...current, [name]: value }));
      clearError(name);
    },
  });

  return (
    <div className="grid gap-x-16 gap-y-10 pt-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
        className="space-y-6"
      >
        <h1 className="text-display text-3xl sm:text-4xl">Create a token</h1>
        <div className="flex gap-5">
          <ImageField preview={image?.preview} error={errors.image} onChange={selectImage} />
          <div className="flex-1 space-y-6">
            <TextField label="Name" maxLength={32} {...field('name')} />
            <TextField label="Ticker" maxLength={10} {...field('symbol')} />
          </div>
        </div>
        <Field label="Description" hint="Optional" error={errors.description}>
          {(control) => (
            <textarea
              {...control}
              rows={3}
              maxLength={500}
              value={fields.description}
              onChange={({ target }) => field('description').onChange(target.value)}
              className={`${inputClass} py-2`}
            />
          )}
        </Field>
        <div className="grid gap-6 sm:grid-cols-3">
          <TextField label="Website" hint="Optional" type="url" {...field('website')} />
          <TextField label="X" hint="Optional" type="url" {...field('twitter')} />
          <TextField label="Telegram" hint="Optional" type="url" {...field('telegram')} />
        </div>
        <TextField
          label={`Your first buy in ${launch?.quoteSymbol ?? 'SOL'}`}
          hint="Optional"
          inputMode="decimal"
          value={firstBuy}
          error={errors.firstBuy}
          onChange={(value) => {
            setFirstBuy(value);
            clearError('firstBuy');
          }}
        />
        {wallet ? (
          <Button type="submit" size="lg" disabled={!launch || create.isPending}>
            {create.isPending ? 'Creating, check your wallet' : 'Create token'}
          </Button>
        ) : (
          <ConnectWallet size="lg">Connect a wallet to create it</ConnectWallet>
        )}
      </form>

      <aside className="space-y-8">
        <div className="border-t border-ink pt-4">
          <h2 className="font-semibold">On the board</h2>
          <div className="mt-3 flex items-center gap-3">
            <TokenMark symbol={fields.symbol || '?'} icon={image?.preview} />
            <div className="min-w-0">
              <p className="truncate font-semibold">{fields.symbol || 'TICKER'}</p>
              <p className="truncate text-muted">{fields.name || 'Name'}</p>
            </div>
          </div>
        </div>
        {launch && <Terms launch={launch} />}
      </aside>
    </div>
  );
}

function MissingConfig() {
  return (
    <div className="max-w-xl py-16">
      <h1 className="text-display text-3xl">This site has no launch config yet</h1>
      <p className="mt-4 text-muted">
        Every token launches with a DBC config, which sets its curve and fees. Create one with{' '}
        <code className="text-ink">pnpm studio dbc-create-config</code>, set its address as{' '}
        <code className="text-ink">NEXT_PUBLIC_POOL_CONFIG_KEY</code> in{' '}
        <code className="text-ink">.env</code> and restart the site.
      </p>
    </div>
  );
}

async function uploadMetadata(fields: Record<string, string | File>): Promise<string> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.append(name, value);
  }
  const response = await fetch('/api/metadata', { method: 'POST', body: form });
  // A proxy or a rate limiter in front of the route may answer with plain text.
  const { uri, error } = await response.json().catch(() => ({}));
  if (!response.ok || !uri) {
    throw new Error(error ?? `The upload failed with status ${response.status}`);
  }
  return uri;
}

const inputClass =
  'w-full rounded-mark border border-line bg-transparent px-3 text-base outline-none hover:border-muted focus:border-ink';

/** Ties an input to the error text under it. */
const controlProps = (id: string, error: string | undefined) => ({
  id,
  'aria-invalid': !!error,
  'aria-describedby': error ? `${id}-error` : undefined,
});

interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
}

function Field({
  label,
  hint,
  error,
  children,
}: FieldProps & { children: (control: ReturnType<typeof controlProps>) => ReactNode }) {
  const id = `field-${label.toLowerCase().replaceAll(' ', '-')}`;
  return (
    <div>
      <label htmlFor={id} className="mb-2 flex justify-between font-semibold">
        {label}
        {hint && <span className="font-normal text-muted">{hint}</span>}
      </label>
      {children(controlProps(id, error))}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-down">
          {error}
        </p>
      )}
    </div>
  );
}

type TextFieldProps = FieldProps & {
  onChange: (value: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'>;

function TextField({ label, hint, error, onChange, ...input }: TextFieldProps) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(control) => (
        <input
          {...control}
          type="text"
          autoComplete="off"
          onChange={({ target }) => onChange(target.value)}
          className={`${inputClass} h-11`}
          {...input}
        />
      )}
    </Field>
  );
}

interface ImageFieldProps {
  preview: string | undefined;
  error: string | undefined;
  onChange: (file: File | undefined) => void;
}

function ImageField({ preview, error, onChange }: ImageFieldProps) {
  return (
    <div className="w-32 shrink-0">
      <span className="mb-2 block font-semibold">Image</span>
      <label className="grid size-32 cursor-pointer place-items-center overflow-hidden rounded-mark border border-dashed border-muted text-center text-muted focus-within:border-ink hover:border-ink">
        {preview ? (
          <img src={preview} alt="Token image" className="size-full object-cover" />
        ) : (
          <span className="px-3">Choose a file, up to 2 MB</span>
        )}
        <input
          {...controlProps('field-image', error)}
          type="file"
          accept={Object.keys(IMAGE_EXTENSIONS).join(',')}
          onChange={({ target }) => onChange(target.files?.[0])}
          className="sr-only"
        />
      </label>
      {error && (
        <p id="field-image-error" role="alert" className="mt-1.5 text-down">
          {error}
        </p>
      )}
    </div>
  );
}
