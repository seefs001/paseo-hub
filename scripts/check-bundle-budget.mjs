import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const ASSETS_DIR = join(process.cwd(), ".output", "client", "assets");
const DEFAULT_MAX_GZIP_KIB = 300;
const CHUNK_BUDGET_KIB = new Map([
  ["reference-", 800],
  ["public-api-", 260],
]);

function budgetFor(filename) {
  for (const [prefix, kib] of CHUNK_BUDGET_KIB) {
    if (filename.startsWith(prefix)) return kib;
  }
  return DEFAULT_MAX_GZIP_KIB;
}

const files = readdirSync(ASSETS_DIR).filter(
  (name) => name.endsWith(".js") || name.endsWith(".css"),
);
const entries = files
  .map((name) => {
    const raw = readFileSync(join(ASSETS_DIR, name));
    const gzipBytes = gzipSync(raw, { level: 9 }).byteLength;
    return {
      name,
      rawKiB: raw.byteLength / 1024,
      gzipKiB: gzipBytes / 1024,
      budgetKiB: budgetFor(name),
    };
  })
  .sort((a, b) => b.gzipKiB - a.gzipKiB);

const failures = entries.filter((entry) => entry.gzipKiB > entry.budgetKiB);
for (const entry of entries.slice(0, 8)) {
  const status = entry.gzipKiB > entry.budgetKiB ? "FAIL" : "OK";
  process.stdout.write(
    `${status} ${entry.name}: ${entry.gzipKiB.toFixed(1)} KiB gzip (${entry.rawKiB.toFixed(1)} KiB raw, budget ${entry.budgetKiB} KiB)\n`,
  );
}

if (failures.length > 0) {
  process.stderr.write(
    `Bundle budget exceeded by ${failures.length} asset(s): ${failures.map((f) => f.name).join(", ")}\n`,
  );
  process.exit(1);
}
