// Same shape as UUID_RE in lib/school/api.ts, which is server-only and can't be imported by client code.
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
