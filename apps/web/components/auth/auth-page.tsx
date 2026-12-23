import type { ReactNode } from "react";
import { PoweredBy } from "@/components/powered-by";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import type { ShellTenant } from "@/lib/tenant";

/** School-branded frame for the sign-in screens (phone first: one column, full width up to 28rem). */
export function AuthPage({
  school,
  title,
  description,
  children,
  footer,
}: {
  school: ShellTenant;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { tenant, branding } = school;
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-4">
      <div className="flex flex-col items-center gap-3 text-center">
        {branding.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- school logo from branding
          <img src={branding.logo_url} alt="" width={72} height={72} className="size-18 rounded-xl" />
        ) : null}
        <h1 className="text-xl font-semibold">{tenant.name}</h1>
      </div>
      <Card>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {children}
      </Card>
      {footer}
      {branding.show_powered_by ? <PoweredBy /> : null}
    </main>
  );
}
