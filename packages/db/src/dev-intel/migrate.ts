// Isolated migrator for the fork's `dev_intel` schema. Upstream drizzle-kit
// never reads this folder; run it after `src/migrate.ts`.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const migrationsFolder = fileURLToPath(new URL('../../drizzle-dev-intel', import.meta.url));
// Same key as src/migrate.ts, so a standalone run waits for boot migrations.
const MIGRATION_LOCK_KEY = 804_216_551;

export async function applyDevIntelMigrations(
  sql: postgres.Sql,
  folder = migrationsFolder,
): Promise<string[]> {
  await sql`CREATE SCHEMA IF NOT EXISTS dev_intel`;
  await sql`
    CREATE TABLE IF NOT EXISTS dev_intel.schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  const appliedRows = await sql<{ id: string }[]>`
    SELECT id FROM dev_intel.schema_migrations
  `;
  const applied = new Set(appliedRows.map((row) => row.id));
  const files = readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const statements = readFileSync(join(folder, file), 'utf8')
      .split('--> statement-breakpoint')
      .map((part) => part.trim())
      .filter(Boolean);
    await sql.begin(async (tx) => {
      for (const statement of statements) {
        await tx.unsafe(statement);
      }
      await tx`INSERT INTO dev_intel.schema_migrations (id) VALUES (${file})`;
    });
    ran.push(file);
  }
  return ran;
}

export async function runDevIntelMigrationsCli() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set — cannot run dev_intel migrations.');
  }

  const sql = postgres(connectionString, { max: 1, max_lifetime: null });
  try {
    const [{ locked }] = await sql<{ locked: boolean }[]>`
      select pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) as locked
    `;
    if (!locked) {
      console.log('⏳ Another instance is migrating dev_intel, waiting for it to finish...');
      await sql`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    }

    console.log('⏳ Running dev_intel migrations...');
    const ran = await applyDevIntelMigrations(sql);
    if (ran.length === 0) {
      console.log('✅ dev_intel migrations already applied');
    } else {
      console.log(`✅ Applied ${ran.length} dev_intel migration(s): ${ran.join(', ')}`);
    }
  } finally {
    await sql.end();
  }
}

if (import.meta.main) {
  await runDevIntelMigrationsCli();
}
