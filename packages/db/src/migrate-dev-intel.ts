// Spec-home `just migrate` looks for this path after upstream migrations.
import { runDevIntelMigrationsCli } from './dev-intel/migrate';

await runDevIntelMigrationsCli();
