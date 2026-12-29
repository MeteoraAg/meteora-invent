import type { Metadata } from 'next';
import { LaunchForm } from '@/components/launch-form';

export const metadata: Metadata = { title: 'Create a token' };

export default function CreatePage() {
  return <LaunchForm />;
}
