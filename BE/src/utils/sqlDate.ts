// Date → 'YYYY-MM-DD HH:MM:SS' in UTC, for raw SQL replacements.
// Sequelize stores model dates in UTC, but formats a Date passed as a raw-query replacement in the
// server's LOCAL time zone (verified: 12:00Z becomes '14:00' on an EET machine). Comparing stored
// dates with such a value is then off by the UTC offset, so raw queries must pass this string.
export const toSqlUtc = (d: Date): string => d.toISOString().slice(0, 19).replace("T", " ");
