import { notFound } from "next/navigation";
import { ApiSchoolDetail } from "@/components/platform/api-school-detail";
import { SchoolDetail } from "@/components/platform/school-detail";
import { UUID_RE } from "@/lib/platform/api";
import { isApiMode } from "@/lib/tenant";
import { findPlatformSchool, planName } from "@/mocks/platform";

// Planned API: GET /platform/tenants/{id}; PATCH modules and status (mocked as client state here).
export default async function SchoolDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (isApiMode()) {
    // API mode: the path segment is the school id (uuid).
    if (!UUID_RE.test(slug)) notFound();
    return <ApiSchoolDetail id={slug} />;
  }
  const school = findPlatformSchool(slug);
  if (!school) notFound();
  return <SchoolDetail school={school} plan={planName(school.subscription.plan_id)} />;
}
