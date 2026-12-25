import { ApiImportHomePage } from "@/components/students/import-pages";

// API mode only (mock mode: 404).
export default async function Page({ searchParams }: { searchParams: Promise<{ download?: string }> }) {
  return <ApiImportHomePage failed={(await searchParams).download === "failed"} />;
}
