import { Board } from '@/components/board';
import { BOARDS } from '@/lib/market-data';

export default async function BoardPage({ searchParams }: PageProps<'/'>) {
  const { board } = await searchParams;
  return <Board board={BOARDS.find((name) => name === board) ?? 'recent'} />;
}
