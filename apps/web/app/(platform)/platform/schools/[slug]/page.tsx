import { notFound } from "next/navigation";
import { SchoolDetail } from "@/components/platform/school-detail";
import { findPlatformSchool, planName } from "@/mocks/platform";

// Planned API: GET /platform/tenants/{id}; PATCH modules and status (mocked as client state here).
export default async function SchoolDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const school = findPlatformSchool(slug);
  if (!school) notFound();
  return <SchoolDetail school={school} plan={planName(school.subscription.plan_id)} />;
}
