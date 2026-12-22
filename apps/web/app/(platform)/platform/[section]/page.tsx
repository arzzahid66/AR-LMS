import { SectionPlaceholder } from "@/components/section-placeholder";

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  return <SectionPlaceholder section={section} />;
}
