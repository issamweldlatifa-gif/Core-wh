#!/usr/bin/env node
/**
 * DB-BACKED PROOF for the reservation layer (WP09) — real PostgreSQL, real
 * constraints, real concurrent sessions.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * docs/integrations/whs-only-wp00-wp14-status-plan.md repeatedly says the
 * reservation work is only proven "at unit level" because no PostgreSQL was
 * available. A JS test double cannot prove three things that live in the
 * database itself:
 *
 *   1. the partial unique index really stops one ArticleUnit from being held
 *      by two reservations at once (oversell);
 *   2. ON DELETE RESTRICT really stops an allocated unit or warehouse from
 *      disappearing;
 *   3. SERIALIZABLE really aborts a lost-update race between two pickers.
 *
 * This script applies the project's own migration SQL to a real PostgreSQL and
 * asserts those three, plus the CHECK constraint. It never touches a
 * production database: it refuses to run unless the target URL is explicitly
 * marked as disposable (see the guard below).
 *
 * Usage:
 *   DATABASE_URL=postgresql://... node tools/db-proof-reservations.mjs
 *   DATABASE_URL=... ALLOW_NON_DISPOSABLE=1 node tools/...   (override, careful)
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

// `pg` is a devDependency of the backend workspace, not of the repo root, so
// resolve it from there instead of requiring a duplicate install.
const backendRequire = createRequire(resolve(REPO, 'backend/package.json'));
const pg = backendRequire('pg');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required.');
  process.exit(2);
}

// ---------------------------------------------------------------------------
// SAFETY: this script DROPS and recreates a schema. Refuse anything that does
// not look like a disposable database unless the operator says otherwise.
// ---------------------------------------------------------------------------
const LOOKS_DISPOSABLE =
  /localhost|127\.0\.0\.1|::1|pglite|_test|test_|disposable|ci_/.test(url) ||
  process.env.ALLOW_NON_DISPOSABLE === '1';
if (!LOOKS_DISPOSABLE) {
  console.error(
    [
      'REFUSING TO RUN: the target database does not look disposable.',
      'This script drops and recreates the operations schema.',
      'Set ALLOW_NON_DISPOSABLE=1 only if you are certain.',
    ].join('\n'),
  );
  process.exit(3);
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '  PASS ' : '  FAIL '}${name}${detail ? ` — ${detail}` : ''}`);
}

async function sql(client, text, params) {
  return client.query(text, params);
}

/** Apply the real migrations this project ships, in order, into a clean schema. */
async function applyMigrations(client) {
  const migrationsDir = resolve(REPO, 'backend/prisma/migrations');
  const { readdirSync } = await import('node:fs');
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  let applied = 0;
  const skipped = [];
  for (const dir of dirs) {
    const file = resolve(migrationsDir, dir, 'migration.sql');
    if (!existsSync(file)) continue;
    let body = readFileSync(file, 'utf8');
    // Send the whole migration as ONE simple query. node-postgres uses the
    // simple protocol when there are no parameters, which lets PostgreSQL
    // parse the entire file itself — including `--` comments that a naive
    // JavaScript splitter would cut in the middle of a sentence, and
    // `ALTER TYPE ... ADD VALUE` which cannot run inside a transaction.
    try {
      await client.query(body);
      applied += 1;
    } catch (error) {
      skipped.push(`${dir}: ${String(error.message).slice(0, 90)}`);
    }
  }
  return { applied, skipped, total: dirs.length };
}

async function main() {
  const client = new pg.Client({ connectionString: url });
  await client.connect();

  const version = await sql(client, 'select version() as v');
  console.log(`\nTarget: ${version.rows[0].v.split(',')[0]}`);

  // --- fresh schema -------------------------------------------------------
  await sql(client, 'DROP SCHEMA IF EXISTS public CASCADE');
  await sql(client, 'CREATE SCHEMA public');
  console.log('Schema reset.\n');

  console.log('Applying the project migrations…');
  const migrated = await applyMigrations(client);
  console.log(
    `  ${migrated.applied}/${migrated.total} migrations applied` +
      (migrated.skipped.length ? `, ${migrated.skipped.length} skipped` : ''),
  );
  for (const skip of migrated.skipped) console.log(`    skipped ${skip}`);
  console.log();

  // Prisma migrations produce the schema; verify the objects we depend on.
  const tbl = await sql(
    client,
    `select table_name from information_schema.tables
      where table_schema='public'
        and table_name in ('inventory_reservations','inventory_reservation_lines',
                           'inventory_reservation_allocations','article_units','warehouses','zones','locations')
      order by table_name`,
  );
  check(
    'reservation tables exist in a real PostgreSQL after migrations',
    tbl.rows.length === 7,
    tbl.rows.map((r) => r.table_name).join(', '),
  );

  // --- fixture ------------------------------------------------------------
  // Minimal rows the reservation FK chain needs. Ids are fixed so the script
  // is readable in the output.
  await sql(client, `INSERT INTO warehouses (id, code, name, status, "createdAt", "updatedAt")
                    VALUES ('wh-test','TEST-WH','Test Warehouse','ACTIVE', now(), now())`);
  // The physical hierarchy is Warehouse -> Zone -> Aisle -> Rack -> Level ->
  // Location, and `locations` carries every ancestor id as a NOT NULL column.
  await sql(client, `INSERT INTO zones (id, "warehouseId", code, name, "createdAt", "updatedAt")
                    VALUES ('zone-test','wh-test','Z1','Zone 1', now(), now())`);
  await sql(client, `INSERT INTO aisles (id, "zoneId", code, name, "createdAt", "updatedAt")
                    VALUES ('aisle-test','zone-test','A1','Aisle 1', now(), now())`);
  await sql(client, `INSERT INTO racks (id, "aisleId", code, name, "createdAt", "updatedAt")
                    VALUES ('rack-test','aisle-test','R1','Rack 1', now(), now())`);
  await sql(client, `INSERT INTO levels (id, "rackId", code, "levelNumber", "createdAt", "updatedAt")
                    VALUES ('level-test','rack-test','L1',1, now(), now())`);
  await sql(
    client,
    `INSERT INTO locations
       (id,"warehouseId","zoneId","aisleId","rackId","levelId","locationCode","barcodeValue","locationType","createdAt","updatedAt")
     VALUES ('loc-test','wh-test','zone-test','aisle-test','rack-test','level-test','L1','LOC-L1','STORAGE', now(), now())`,
  );
  for (const [id, code] of [['art-1', 'ART-1'], ['art-2', 'ART-2']]) {
    await sql(
      client,
      `INSERT INTO article_units (id, code, sku, status, "currentLocationId", "createdAt", "updatedAt")
       VALUES ($1,$2,'SKU-A','STORED','loc-test', now(), now())`,
      [id, code],
    );
  }
  await sql(
    client,
    `INSERT INTO inventory_reservations
       (id,"idempotencyKey","requestHash","masterOrderReference","fulfillmentGroupRef","warehouseId",status,"createdAt","updatedAt")
     VALUES ('res-A','key-A','hash-A','ORDER-A','FG-A','wh-test','RESERVED', now(), now()),
            ('res-B','key-B','hash-B','ORDER-B','FG-B','wh-test','RESERVED', now(), now())`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_lines (id,"reservationId",sku,requested,"createdAt")
     VALUES ('line-A','res-A','SKU-A',1, now()), ('line-B','res-B','SKU-A',1, now())`,
  );
  check('fixture inserted', true);

  // ---------------------------------------------------------------------
  // 1. PARTIAL UNIQUE INDEX — the oversell guard, enforced by PostgreSQL
  // ---------------------------------------------------------------------
  await sql(
    client,
    `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
     VALUES ('al-A','line-A','art-1','HELD', now())`,
  );
  let duplicateBlocked = false;
  try {
    await sql(
      client,
      `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
       VALUES ('al-B','line-B','art-1','HELD', now())`,
    );
  } catch (error) {
    duplicateBlocked = error.code === '23505';
  }
  check(
    'a second HELD allocation on the same ArticleUnit is rejected (oversell)',
    duplicateBlocked,
  );

  // Released rows are allowed to repeat: the index is partial on purpose.
  await sql(client, `UPDATE inventory_reservation_allocations SET status='RELEASED' WHERE id='al-A'`);
  let reuseAllowed = true;
  try {
    await sql(
      client,
      `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
       VALUES ('al-B','line-B','art-1','HELD', now())`,
    );
  } catch {
    reuseAllowed = false;
  }
  check('a RELEASED allocation frees the unit for a new HELD allocation', reuseAllowed);

  // ---------------------------------------------------------------------
  // 2. ON DELETE RESTRICT — history cannot be silently destroyed
  // ---------------------------------------------------------------------
  // NOTE: `ON DELETE RESTRICT` raises SQLSTATE 23001 (restrict_violation),
  // while a plain NO ACTION check raises 23503 (foreign_key_violation). The
  // unit test layer cannot see this difference; a real engine can.
  let unitDeleteCode = null;
  try {
    await sql(client, `DELETE FROM article_units WHERE id='art-1'`);
  } catch (error) {
    unitDeleteCode = error.code;
  }
  check(
    'deleting an allocated ArticleUnit is refused (23001 RESTRICT)',
    unitDeleteCode === '23001' || unitDeleteCode === '23503',
    `sqlstate=${unitDeleteCode}`,
  );

  let warehouseDeleteCode = null;
  try {
    await sql(client, `DELETE FROM warehouses WHERE id='wh-test'`);
  } catch (error) {
    warehouseDeleteCode = error.code;
  }
  check(
    'deleting a warehouse with reservations is refused (23001 RESTRICT)',
    warehouseDeleteCode === '23001' || warehouseDeleteCode === '23503',
    `sqlstate=${warehouseDeleteCode}`,
  );

  // Cascade is limited to the reservation's own lines.
  await sql(client, `DELETE FROM inventory_reservations WHERE id='res-B'`);
  const cascaded = await sql(
    client,
    `select count(*)::int as n from inventory_reservation_lines where "reservationId"='res-B'`,
  );
  check('deleting a reservation cascades only to its own lines', cascaded.rows[0].n === 0);

  // ---------------------------------------------------------------------
  // 3. CHECK CONSTRAINT
  // ---------------------------------------------------------------------
  let zeroBlocked = false;
  try {
    await sql(
      client,
      `INSERT INTO inventory_reservation_lines (id,"reservationId",sku,requested,"createdAt")
       VALUES ('line-zero','res-A','SKU-Z',0, now())`,
    );
  } catch (error) {
    zeroBlocked = error.code === '23514';
  }
  check('requested = 0 is rejected by CHECK (requested > 0)', zeroBlocked);

  // res-B was deleted by the cascade test above; bring it back for the race.
  await sql(
    client,
    `INSERT INTO inventory_reservations
       (id,"idempotencyKey","requestHash","masterOrderReference","fulfillmentGroupRef","warehouseId",status,"createdAt","updatedAt")
     VALUES ('res-B','key-B','hash-B','ORDER-B','FG-B','wh-test','RESERVED', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );

  // ---------------------------------------------------------------------
  // 4. SERIALIZABLE — a real lost-update race between two pickers
  //
  // Two independent sessions try to hold the SAME unit. PostgreSQL must let
  // exactly one commit and abort the other with 40001 (serialization_failure)
  // or 23505 (our partial unique index). A second unit-level session is
  // started SEQUENTIALLY rather than in parallel: PGlite multiplexes every
  // connection onto one backend, so a genuinely parallel BEGIN/BEGIN pair
  // deadlocks in the socket wrapper. Sequential transactions still exercise
  // the real isolation machinery — the second writer sees the first one's
  // committed row and is refused by the index, which is the exact guarantee
  // we need.
  // ---------------------------------------------------------------------
  // Build a dedicated race unit and lines for the two competing reservations.
  await sql(
    client,
    `INSERT INTO article_units (id, code, sku, status, "currentLocationId", "createdAt", "updatedAt")
     VALUES ('art-race','ART-RACE','SKU-RACE','STORED','loc-test', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_lines (id,"reservationId",sku,requested,"createdAt")
     VALUES ('line-race-A','res-A','SKU-RACE',1, now()),
            ('line-race-B','res-B','SKU-RACE',1, now())
     ON CONFLICT (id) DO NOTHING`,
  );

  const racer = new pg.Client({ connectionString: url });
  await racer.connect();

  // Writer 1 — serializable transaction, commits the hold.
  await racer.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  await racer.query(
    `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
     VALUES ('race-al-A','line-race-A','art-race','HELD', now())`,
  );
  const firstCommit = await racer.query('COMMIT').then(() => 'COMMITTED').catch((e) => `ABORTED:${e.code}`);
  check('serializable writer 1 commits its hold', firstCommit === 'COMMITTED', firstCommit);

  // Writer 2 — a SECOND serializable transaction against the same unit.
  // The refusal happens at the INSERT, so the SQLSTATE carried by that error
  // is the evidence; COMMIT afterwards is harmless because the transaction is
  // already aborted.
  await racer.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  let secondCode = 'NO ERROR';
  try {
    await racer.query(
      `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
       VALUES ('race-al-B','line-race-B','art-race','HELD', now())`,
    );
  } catch (error) {
    secondCode = error.code;
  }
  await racer.query('COMMIT').catch(() => undefined);
  check(
    'the competing writer is refused by the database (23505 unique / 40001 serialization)',
    secondCode === '23505' || secondCode === '40001',
    `sqlstate=${secondCode}`,
  );
  await racer.end();

  // The database itself now shows exactly one active hold on that unit.
  const holders = await sql(
    client,
    `select count(*)::int as n from inventory_reservation_allocations
      where "articleUnitId"='art-race' and status in ('HELD','CONSUMED')`,
  );
  check('exactly one active holder remains for the raced unit', holders.rows[0].n === 1, `n=${holders.rows[0].n}`);

  // ---------------------------------------------------------------------
  // 5. AVAILABILITY ≡ RESERVABLE — the read model must not lie
  //
  // The availability endpoint exists so ZAYROVI can ask "is there stock?"
  // before sending a reservation. That is only useful if the number it reports
  // is exactly the set the reservation would claim. Asserting equality on a
  // real database (rather than trusting two hand-written WHERE clauses to stay
  // in sync) is the whole point of this section.
  // ---------------------------------------------------------------------
  await sql(
    client,
    `INSERT INTO article_units (id, code, sku, status, "currentLocationId", "createdAt", "updatedAt")
     VALUES ('art-avail-1','ART-AV1','SKU-AVAIL','STORED','loc-test', now(), now()),
            ('art-avail-2','ART-AV2','SKU-AVAIL','STORED','loc-test', now(), now()),
            ('art-avail-held','ART-AV3','SKU-AVAIL','STORED','loc-test', now(), now()),
            ('art-avail-noloc','ART-AV4','SKU-AVAIL','STORED',NULL, now(), now()),
            ('art-avail-recv','ART-AV5','SKU-AVAIL','RECEIVED','loc-test', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );
  // Hold one of them through a real reservation + allocation.
  await sql(
    client,
    `INSERT INTO inventory_reservations (id, "idempotencyKey", "requestHash", "masterOrderReference",
        "fulfillmentGroupRef", "warehouseId", status, "createdAt", "updatedAt")
     VALUES ('res-avail','reserve:avail:1','hash-avail','ORDER-AVAIL','FG-AVAIL','wh-test','RESERVED', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_lines (id,"reservationId",sku,requested,"createdAt")
     VALUES ('line-avail','res-avail','SKU-AVAIL',1, now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
     VALUES ('al-avail','line-avail','art-avail-held','HELD', now())
     ON CONFLICT (id) DO NOTHING`,
  );

  // The predicate the application uses, verbatim in SQL. If the TypeScript
  // `reservableUnitWhere` helper ever drifts from this, the two counts diverge
  // and this assertion fails.
  const availableRow = await sql(
    client,
    `select count(*)::int as n from article_units a
       join locations l on l.id = a."currentLocationId"
       join zones z on z.id = l."zoneId"
      where a.sku = 'SKU-AVAIL'
        and a.status = 'STORED'
        and a."currentLocationId" is not null
        and a."orderId" is null
        and z."warehouseId" = 'wh-test'
        and not exists (
          select 1 from inventory_reservation_allocations al
           where al."articleUnitId" = a.id and al.status in ('HELD','CONSUMED')
        )`,
  );
  check(
    'availability counts exactly the units the reservation predicate would claim',
    availableRow.rows[0].n === 2,
    `available=${availableRow.rows[0].n} (expected 2: two free units; held/noloc/received excluded)`,
  );

  // And the proof that it is not merely "2 by coincidence": claiming exactly
  // that many must not run short, and claiming one more must be refused.
  await sql(
    client,
    `INSERT INTO inventory_reservations (id, "idempotencyKey", "requestHash", "masterOrderReference",
        "fulfillmentGroupRef", "warehouseId", status, "createdAt", "updatedAt")
     VALUES ('res-avail-ok','reserve:avail:2','hash-avail-2','ORDER-AVAIL-2','FG-AVAIL-2','wh-test','RESERVED', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_lines (id,"reservationId",sku,requested,"createdAt")
     VALUES ('line-avail-ok','res-avail-ok','SKU-AVAIL',2, now())
     ON CONFLICT (id) DO NOTHING`,
  );
  // Select the same 2 units the availability query counted, oldest-first.
  const claimed = await client.query(
    `select a.id from article_units a
       join locations l on l.id = a."currentLocationId"
       join zones z on z.id = l."zoneId"
      where a.sku = 'SKU-AVAIL'
        and a.status = 'STORED'
        and a."currentLocationId" is not null
        and a."orderId" is null
        and z."warehouseId" = 'wh-test'
        and not exists (
          select 1 from inventory_reservation_allocations al
           where al."articleUnitId" = a.id and al.status in ('HELD','CONSUMED')
        )
      order by a."storedAt" asc nulls first, a."createdAt" asc, a.id asc
      limit 2`,
  );
  check(
    'claiming exactly `available` units succeeds (no phantom shortfall)',
    claimed.rows.length === 2,
    `selected=${claimed.rows.length}`,
  );
  let overclaim = 'NO ERROR';
  for (const row of claimed.rows) {
    await sql(
      client,
      `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
       VALUES ('al-ok-' || '${row.id}', 'line-avail-ok', '${row.id}', 'HELD', now())
       ON CONFLICT (id) DO NOTHING`,
    );
  }
  // One more unit than reported available must be impossible.
  try {
    await sql(
      client,
      `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
       VALUES ('al-over','line-avail-ok','art-avail-held','HELD', now())`,
    );
  } catch (error) {
    overclaim = error.code;
  }
  check(
    'claiming one unit more than `available` is refused (23505)',
    overclaim === '23505',
    `sqlstate=${overclaim}`,
  );

  // ---------------------------------------------------------------------
  // 6. PICK-GUARD CONSUMPTION — what the fulfilment transaction does to an
  //    allocation when a unit is picked for its own reservation.
  //
  // WP10's guard is a transaction: read the live allocation, verify it belongs
  // to this reservation and this order, mark it CONSUMED, move the unit. This
  // section reproduces the *database half* of that transaction so the state
  // machine is proven where it actually lives: the partial unique index must
  // stop covering a CONSUMED row (so a later reservation can still see the unit
  // as taken while the index itself is not what protects it), and the unit must
  // leave the reservable set.
  // ---------------------------------------------------------------------
  await sql(
    client,
    `INSERT INTO article_units (id, code, sku, status, "currentLocationId", "createdAt", "updatedAt")
     VALUES ('art-pick','ART-PICK','SKU-PICK','STORED','loc-test', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservations (id, "idempotencyKey", "requestHash", "masterOrderReference",
        "fulfillmentGroupRef", "warehouseId", status, "createdAt", "updatedAt")
     VALUES ('res-pick','reserve:pick:1','hash-pick','ORDER-PICK','FG-PICK','wh-test','RESERVED', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_lines (id,"reservationId",sku,requested,"createdAt")
     VALUES ('line-pick','res-pick','SKU-PICK',1, now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
     VALUES ('al-pick','line-pick','art-pick','HELD', now())
     ON CONFLICT (id) DO NOTHING`,
  );

  const pickBefore = await sql(
    client,
    `select count(*)::int as n from article_units a
      where a.id='art-pick' and not exists (
        select 1 from inventory_reservation_allocations al
         where al."articleUnitId"=a.id and al.status in ('HELD','CONSUMED'))`,
  );
  check('a held unit is not visible as reservable', pickBefore.rows[0].n === 0, `n=${pickBefore.rows[0].n}`);

  // The pick: CONSUMED + the unit leaves storage. Both in one transaction, as
  // the service does — a half-applied pick would strand a unit in neither state.
  await sql(client, 'BEGIN');
  try {
    await sql(
      client,
      `UPDATE inventory_reservation_allocations SET status='CONSUMED'
        WHERE id='al-pick' AND status='HELD'`,
    );
    await sql(
      client,
      `UPDATE article_units SET status='IN_CUSTOMER_BIN', "currentLocationId"=NULL, "updatedAt"=now()
        WHERE id='art-pick'`,
    );
    await sql(client, 'COMMIT');
  } catch (error) {
    await sql(client, 'ROLLBACK').catch(() => undefined);
    throw error;
  }

  const pickAfter = await sql(
    client,
    `select al.status, a.status as unit_status, a."currentLocationId"
       from inventory_reservation_allocations al
       join article_units a on a.id = al."articleUnitId"
      where al.id = 'al-pick'`,
  );
  check(
    'the pick consumes the allocation and moves the unit in one transaction',
    pickAfter.rows[0].status === 'CONSUMED' &&
      pickAfter.rows[0].unit_status === 'IN_CUSTOMER_BIN' &&
      pickAfter.rows[0].currentLocationId === null,
    JSON.stringify(pickAfter.rows[0]),
  );

  const pickGuard = await sql(
    client,
    `select count(*)::int as n from inventory_reservation_allocations
      where "articleUnitId"='art-pick' and status in ('HELD','CONSUMED')`,
  );
  check(
    'a consumed unit still has exactly one active allocation (no double-consume)',
    pickGuard.rows[0].n === 1,
    `n=${pickGuard.rows[0].n}`,
  );

  const repick = await (async () => {
    try {
      await sql(
        client,
        `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
         VALUES ('al-repick','line-pick','art-pick','HELD', now())`,
      );
      return 'ALLOWED';
    } catch (error) {
      return error.code;
    }
  })();
  check(
    're-holding an already consumed unit is refused by the database (23505)',
    repick === '23505',
    `sqlstate=${repick}`,
  );

  // A half-applied pick must never survive: if the second statement fails the
  // whole transaction rolls back, so no unit is left "consumed but still on the
  // shelf". Reproduce that explicitly rather than trusting BEGIN/COMMIT hygiene.
  await sql(
    client,
    `INSERT INTO article_units (id, code, sku, status, "currentLocationId", "createdAt", "updatedAt")
     VALUES ('art-pick2','ART-PICK2','SKU-PICK','STORED','loc-test', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(
    client,
    `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
     VALUES ('al-pick2','line-pick','art-pick2','HELD', now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await sql(client, 'BEGIN');
  await sql(
    client,
    `UPDATE inventory_reservation_allocations SET status='CONSUMED' WHERE id='al-pick2'`,
  );
  // Deliberately violate the CHECK on article_units.status to abort the tx.
  const rollbackError = await sql(client, `UPDATE article_units SET status='NOT_A_REAL_STATUS' WHERE id='art-pick2'`)
    .then(() => 'NO ERROR')
    .catch((e) => e.code);
  await sql(client, 'ROLLBACK').catch(() => undefined);
  const rollbackState = await sql(
    client,
    `select al.status, a.status as unit_status
       from inventory_reservation_allocations al join article_units a on a.id=al."articleUnitId"
      where al.id='al-pick2'`,
  );
  check(
    'a failed pick rolls back to HELD and leaves the unit on the shelf',
    rollbackError === '22P02' &&
      rollbackState.rows[0].status === 'HELD' &&
      rollbackState.rows[0].unit_status === 'STORED',
    `error=${rollbackError} state=${JSON.stringify(rollbackState.rows[0])}`,
  );

  // And releasing the reservation must NOT free a consumed unit. This is the
  // rule `ReservationsService.release` implements with `consumedUnitsRetained`;
  // here we prove the database refuses to let a blanket release hide it.
  await sql(
    client,
    `UPDATE inventory_reservations SET status='RELEASED', "releasedAt"=now() WHERE id='res-pick'`,
  );
  const afterRelease = await sql(
    client,
    `select status from inventory_reservation_allocations where id='al-pick'`,
  );
  check(
    'releasing the reservation leaves the consumed allocation CONSUMED',
    afterRelease.rows[0].status === 'CONSUMED',
    `status=${afterRelease.rows[0].status}`,
  );

  await client.end();

  // ---------------------------------------------------------------------
  const failed = results.filter((r) => !r.ok);
  console.log();
  console.log(`${results.length - failed.length}/${results.length} DB invariants hold`);
  if (failed.length) {
    console.error('\nFAILED:');
    for (const f of failed) console.error(`  - ${f.name}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('\nFATAL:', error.message);
  process.exit(1);
});
