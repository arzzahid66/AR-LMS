import { ApiTeacherDay } from "@/components/roll-call/teacher-day";
import { TeacherHome } from "@/components/teacher/teacher-home";
import { isApiMode } from "@/lib/tenant";

export default function Page() {
  if (isApiMode()) return <ApiTeacherDay />;
  return <TeacherHome />;
}
