import { ApiImportCheckPage } from "@/components/students/import-pages";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ download?: string }> }) {
  return <ApiImportCheckPage id={(await params).id} failed={(await searchParams).download === "failed"} />;
}
