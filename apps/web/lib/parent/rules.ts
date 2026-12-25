// Parent accounts: the pure rules of the web. No Next.js imports.

/** A user whose only roles are `parent` belongs in the parent app; with a staff role too, in the office. */
export const isParentOnly = (roles: readonly { key: string }[]) => roles.length > 0 && roles.every((r) => r.key === "parent");

export const hasParentRole = (roles: readonly { key: string }[]) => roles.some((r) => r.key === "parent");

/** The API's rule for a username. */
export const USERNAME_RE = /^[A-Za-z0-9._@-]{1,64}$/;
