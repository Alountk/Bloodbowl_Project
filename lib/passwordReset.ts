/** Password-reset policy, shared by the routes and the mail copy. */

/** The mailed link works once, for one hour. */
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

/** Error code for a wrong, expired or already used reset link. */
export const INVALID_RESET_LINK_CODE = "invalid-reset-link";
