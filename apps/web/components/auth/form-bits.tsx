"use client";

import { useActionState, useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from "react";
import type { z } from "zod";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { fieldClass } from "@/components/ui/field";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";

type Action = (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;

/**
 * Server action + the same zod check in the browser first (instant messages, no round trip).
 * The server action validates again; its field errors show when the browser check passed.
 */
export function useAuthForm(action: Action, schema: z.ZodType) {
  const [state, formAction, pending] = useActionState(action, initialAuthState);
  const [local, setLocal] = useState<Record<string, string> | null>(null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    const result = schema.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
    if (result.success) {
      setLocal(null);
    } else {
      event.preventDefault();
      setLocal(fieldErrors(result.error));
    }
  };
  return { state, formAction, pending, onSubmit, errors: local ?? state.fields ?? {}, formError: local ? undefined : state.error };
}

export function AuthInput({
  name,
  label,
  error,
  hint,
  id: customId,
  ...props
}: { name: string; label: string; error?: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = customId ?? `auth-${name}`; // pass `id` when one page has several forms with the same field name
  return (
    <FormField id={id} label={label} error={error} hint={hint}>
      <input name={name} className={fieldClass} {...fieldAria(id, error)} {...props} />
    </FormField>
  );
}

export function FormAlert({ message }: { message?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  // It appears above the button that was tapped and can end up under the edge of a small screen.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" }); // braces: never return its value as a cleanup
  }, [message]);
  if (!message) return null;
  return (
    <p ref={ref} role="alert" className="rounded-md border border-danger-foreground/30 bg-danger px-3 py-2 text-sm text-danger-foreground">
      {message}
    </p>
  );
}
