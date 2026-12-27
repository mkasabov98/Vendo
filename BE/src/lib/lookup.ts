// map[key] for a key from the user: "constructor" or "toString" would find Object's own functions.
export const lookup = <T>(map: Record<string, T>, key: unknown): T | undefined =>
    Object.prototype.hasOwnProperty.call(map, String(key)) ? map[String(key)] : undefined;
