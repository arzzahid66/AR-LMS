import { ApiFeeCheckPage } from "@/components/fee-desk/check-page";

export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { page } = await searchParams;
  return <ApiFeeCheckPage page={Math.min(Math.max(Math.trunc(Number(page)) || 1, 1), 10000)} />;
}
