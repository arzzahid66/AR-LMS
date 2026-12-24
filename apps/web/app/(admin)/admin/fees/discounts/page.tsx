import { ApiDiscountsPage, type DiscountParams } from "@/components/fee-desk/discounts-page";

export default async function Page({ searchParams }: { searchParams: Promise<DiscountParams> }) {
  return <ApiDiscountsPage params={await searchParams} />; // 404 in mock mode
}
