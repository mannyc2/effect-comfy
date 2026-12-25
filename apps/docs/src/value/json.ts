/** Values as the JSON that a page shows or a file holds. */

/** A value as JSON, on one line or with as many spaces for each level. */
export const jsonOf = (value: unknown, spaces?: number): string =>
  // oxlint-disable-next-line effecttsgo/global-json -- all that comes here was JSON before or is as plain, so it can't fail
  JSON.stringify(value, null, spaces) ?? "undefined"
