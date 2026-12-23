// What an auth server action returns to its form. Messages are already translated.
export type AuthFormState = {
  error?: string; // form-level message (role="alert")
  fields?: Record<string, string>; // per-field messages
  done?: boolean; // success without a redirect (forgot / reset)
  values?: Record<string, string>; // non-secret inputs to keep after an error (never passwords)
};

export const initialAuthState: AuthFormState = {};
