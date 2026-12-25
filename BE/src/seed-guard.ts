// Safety check for `npm run seed`.
//
// The seed DROPS AND RECREATES EVERY TABLE (sequelize.sync({ force: true })) in whatever
// database .env points at, then creates demo accounts with publicly known passwords.
// It may only run against a local database, unless the operator explicitly confirms the
// target by repeating the database name:
//
//     SEED_CONFIRM=<DB_NAME> npm run seed
//
// Used, for example, to reset the public demo database on purpose.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "mysql"]); // "mysql" = docker-compose service

export interface SeedTarget {
    host: string;
    port: string;
    database: string;
    nodeEnv: string | undefined;
    confirm: string | undefined;
}

export function seedTargetFromEnv(env: NodeJS.ProcessEnv = process.env): SeedTarget {
    return {
        host: env.DB_HOST || "localhost", // Sequelize's default when DB_HOST is unset
        port: env.DB_PORT || "3306",
        database: env.DB_NAME ?? "",
        nodeEnv: env.NODE_ENV,
        confirm: env.SEED_CONFIRM,
    };
}

// Returns null when seeding is allowed, otherwise the reason it is refused.
export function checkSeedTarget(target: SeedTarget): string | null {
    if (!target.database) return "DB_NAME is not set.";

    const isLocal = LOCAL_HOSTS.has(target.host.toLowerCase());
    const isProduction = target.nodeEnv === "production";
    if (isLocal && !isProduction) return null;

    if (target.confirm === target.database) return null;

    const why = isProduction ? "NODE_ENV is 'production'" : `DB_HOST '${target.host}' is not a local database`;
    return (
        `${why}. The seed would DELETE ALL DATA in '${target.database}'.\n` +
        `If you really want this, run again with SEED_CONFIRM=${target.database}`
    );
}

export function assertSeedAllowed(target: SeedTarget = seedTargetFromEnv()): void {
    console.log(`Seed target: ${target.host}:${target.port}/${target.database} (NODE_ENV=${target.nodeEnv ?? "unset"})`);
    const refusal = checkSeedTarget(target);
    if (refusal) {
        throw new Error(`Refusing to seed: ${refusal}`);
    }
}
