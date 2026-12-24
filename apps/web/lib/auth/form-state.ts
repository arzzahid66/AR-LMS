// What an auth server action returns to its form. Messages are already translated.
export type AuthFormState = {
  error?: string; // form-level message (role="alert")
  fields?: Record<string, string>; // per-field messages
  done?: boolean; // success without a redirect (forgot / reset)
  data?: Record<string, string>; // result to show after success (e.g. the one-time temporary password)
  values?: Record<string, string>; // non-secret inputs to keep after an error (never passwords)
  stale?: boolean; // someone else changed the record: reload before doing anything
};

export const initialAuthState: AuthFormState = {};
