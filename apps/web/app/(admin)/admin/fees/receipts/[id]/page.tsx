import { ApiReceiptPage } from "@/components/fee-desk/receipt-page";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ repeat?: string }> }) {
  return <ApiReceiptPage paymentId={(await params).id} repeat={(await searchParams).repeat === "1"} />; // 404 in mock mode
}
