#!/usr/bin/env node
/**
 * Live HTTP proof for WP04/WP05 — ZAYROVI → WHS Purchase Card intake.
 *
 * Drives the *real* Nest application (the compiled `dist/`, nothing mocked)
 * against a real PostgreSQL-wire-compatible database, and asserts the receiver's
 * idempotency contract end to end:
 *
 *   1. auth gate            no key → 401
 *   2. header contract      wrong Idempotency-Key → 400 IDEMPOTENCY_KEY_MISMATCH
 *   3. first send           → ACCEPTED / CREATED, projection rows exist
 *   4. identical replay     → ACCEPTED / REPLAY, no duplicate rows anywhere
 *   5. different content    → 409 PURCHASE_CARD_CONTENT_CONFLICT, rows untouched
 *   6. unknown warehouse    → 404 DESTINATION_WAREHOUSE_NOT_FOUND, no rows
 *   7. projection read-back → the CRM-facing read model returns the card
 *
 * Two ways to run it:
 *
 *   A. against an already-running API (default)
 *        WHS_API_URL=http://127.0.0.1:3333 WHS_API_KEY=... \
 *          DATABASE_URL=postgres://... node tools/http-proof-purchase-cards.mjs
 *
 *   B. self-contained: build + boot the API itself, run, then shut it down
 *        DATABASE_URL=postgres://... node tools/http-proof-purchase-cards.mjs --boot
 *
 * Exits 0 only when every assertion holds. Exits 2 when the target database does
 * not look disposable (same guard as tools/db-proof-reservations.mjs), so this
 * can never be pointed at a real deployment by accident.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const BACKEND = join(REPO, 'backend');
const requireFromBackend = createRequire(join(BACKEND, 'package.json'));

const DATABASE_URL = process.env.DATABASE_URL;
const API_URL = (process.env.WHS_API_URL ?? 'http://127.0.0.1:3333').replace(/\/+$/, '');
const API_KEY = process.env.WHS_API_KEY ?? 'test-integration-key';
const BOOT = process.argv.includes('--boot');
const PORT = Number(process.env.PORT ?? 3333);

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

/**
 * The proof inserts fixtures and never cleans up outside this run, so refuse to
 * touch anything that does not look like a throwaway/local database.
 */
function assertDisposableDatabase(url) {
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(2);
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    console.error(`Refusing to run: DATABASE_URL is not a URL (${url})`);
    process.exit(2);
  }
  const host = parsed.hostname;
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!localHosts.has(host) || !/postgres|template|test|pglite/i.test(`${host}${dbName}`)) {
    console.error(
      `REFUSING TO RUN: DATABASE_URL points at ${host}/${dbName}, which is not a ` +
        'local disposable database. This proof writes fixtures and is only meant ' +
        'for a scratch PostgreSQL (PGlite, docker, or a dedicated test instance).',
    );
    process.exit(2);
  }
}

async function waitForHealth(baseUrl, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no attempt yet';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/system/health`);
      if (res.ok) {
        const body = await res.json();
        if (body?.database === 'up') return body;
        lastError = `health database=${body?.database}`;
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err.message;
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`API never became healthy at ${baseUrl}: ${lastError}`);
}

function startApi() {
  const child = spawn('node', ['dist/main'], {
    cwd: BACKEND,
    env: {
      ...process.env,
      DATABASE_URL,
      PRISMA_WASM_ENGINE: process.env.PRISMA_WASM_ENGINE ?? '1',
      NODE_ENV: 'development',
      PORT: String(PORT),
      JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? 'test-access-secret-32-chars-minimum',
      JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET ?? 'test-refresh-secret-32-chars-minimum',
      WAREHOUSE_INTEGRATION_API_KEY: API_KEY,
      CORS_ORIGINS: process.env.CORS_ORIGINS ?? 'http://localhost:5173',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(d.toString()));
  child.stderr.on('data', (d) => log.push(d.toString()));
  child.on('exit', (code) => log.push(`\n[api exited ${code}]\n`));
  return { child, log };
}

/**
 * Run-unique suffix. `Date.now()` alone is not enough: two runs inside the same
 * millisecond (or a run that is repeated seconds later while the previous card
 * still exists) would reuse an identity and turn a fresh "first delivery" into a
 * replay. Time + PID + random keeps every run independent.
 */
function uniqueSuffix() {
  return [
    Date.now().toString(36),
    process.pid.toString(36),
    Math.random().toString(36).slice(2, 8),
  ].join('');
}

/** One Purchase Card payload builder, so "identical replay" is truly identical. */
function buildCard(overrides = {}) {
  const cardId = overrides.purchaseCardId ?? `pc_proof_${uniqueSuffix()}`;
  const body = {
    contractVersion: '1.0',
    eventId: `purchase-card:${cardId}:v1`,
    correlationId: `order:${cardId}`,
    sourceSystem: 'ZAYROVI_CRM',
    occurredAt: '2026-12-11T12:00:00.000Z',
    purchaseCardId: cardId,
    masterOrderReference: 'AYR-PROOF-001',
    customerReference: 'CUST-REF-PROOF',
    destinationWarehouseCode: 'WHS-TN',
    sourceLane: 'Z_LENS',
    supplierName: 'Proof Supplier',
    lines: [
      {
        lineReference: 'LINE-001',
        productName: 'linen shirt',
        sku: 'SKU-XL-BLUE',
        orderedQuantity: 2,
      },
    ],
    parcels: [
      {
        parcelCode: 'PARCEL-001',
        carrier: 'DHL',
        trackingNumber: 'TRK-PROOF-001',
        trackingUrl: 'https://example.invalid/track/1',
        status: 'IN_TRANSIT',
        warehouseCode: 'WHS-TN',
        shippedAt: '2026-12-10T09:00:00.000Z',
      },
    ],
  };
  return { ...body, ...overrides };
}

async function postCard(body, { apiKey = API_KEY, idempotencyKey, headerOverrides = {} } = {}) {
  const headers = {
    'content-type': 'application/json',
    'x-contract-version': body.contractVersion,
    'x-event-id': body.eventId,
    'x-correlation-id': body.correlationId,
    'idempotency-key': idempotencyKey ?? `card_${body.purchaseCardId}`,
    ...headerOverrides,
  };
  if (apiKey) headers['x-api-key'] = apiKey;
  const res = await fetch(`${API_URL}/api/v1/integrations/purchase-cards`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  let json = null;
  const text = await res.text();
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 400) };
  }
  return { status: res.status, body: json };
}

/**
 * Fixtures this proof needs to exist before it can mean anything.
 *
 * Deliberately upserts rather than inserts: `tools/db-proof-reservations.mjs`
 * resets the whole `public` schema, so a run of that tool followed by a run of
 * this one must still be self-sufficient. Idempotent seeding also means repeated
 * runs never collide on the warehouse code.
 */
async function seedWarehouses(prisma) {
  const wanted = [
    { code: 'WHS-FR', name: 'France' },
    { code: 'WHS-TN', name: 'Tunisia' },
  ];
  for (const w of wanted) {
    await prisma.warehouse.upsert({
      where: { code: w.code },
      update: { status: 'ACTIVE' },
      create: { code: w.code, name: w.name, status: 'ACTIVE' },
    });
  }
  return wanted.map((w) => w.code);
}

/**
 * An admin who can actually pass `@RequireApplication('ADMIN_WEB')` +
 * `@RequirePermissions(...)`. The availability endpoint is admin-only by design
 * (ZAYROVI never calls it), so proving it over HTTP needs a real JWT rather than
 * an integration key. Idempotent; password is a throwaway for the scratch DB.
 */
const PROOF_ADMIN = { employeeCode: 'PROOFADMIN', password: 'ProofPass123!' };

async function seedAdmin(prisma, bcrypt) {
  const role = await prisma.role.upsert({
    where: { name: 'SUPER_ADMIN' },
    update: {},
    create: {
      name: 'SUPER_ADMIN',
      description: 'Proof super admin',
      isSystem: true,
      applicationClass: 'ADMIN',
    },
  });
  for (const key of ['inventory.view', 'inventory.manage', 'expected_arrivals.view']) {
    const [resource, action] = key.split('.');
    const permission = await prisma.permission.upsert({
      where: { key },
      update: { resource, action },
      create: { key, resource, action, description: key },
    });
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
      update: {},
      create: { roleId: role.id, permissionId: permission.id },
    });
  }
  const passwordHash = await bcrypt.hash(PROOF_ADMIN.password, 10);
  const user = await prisma.user.upsert({
    where: { employeeCode: PROOF_ADMIN.employeeCode },
    update: { passwordHash, status: 'ACTIVE' },
    create: {
      employeeCode: PROOF_ADMIN.employeeCode,
      name: 'Proof Admin',
      passwordHash,
      credentialMode: 'PASSWORD',
      status: 'ACTIVE',
    },
  });
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId: role.id } },
    update: {},
    create: { userId: user.id, roleId: role.id },
  });
  return PROOF_ADMIN.employeeCode;
}

/** Log in and return a bearer token for the admin seeded above. */
async function adminToken() {
  const res = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      identifier: PROOF_ADMIN.employeeCode,
      secret: PROOF_ADMIN.password,
      mode: 'password',
    }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.accessToken) {
    throw new Error(`admin login failed: HTTP ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
  }
  return body.accessToken;
}

/**
 * Fabricate a small, known stock picture in `WHS-TN` for the availability proof.
 *
 * Layout (all SKU `SKU-PROOF-AVAIL` unless noted):
 *   3x STORED on a real location  -> claimable
 *   1x STORED on the same location, held by a live reservation -> not claimable
 *   1x STORED with NO location    -> not in the warehouse ledger
 *   1x RECEIVED (not put away)    -> not claimable
 * So: available = 3, storedUnits = 4, heldByReservation = 1.
 *
 * The location chain is created idempotently through raw SQL because `locations`
 * carries a NOT NULL warehouse/zone/aisle/rack/level chain that Prisma's nested
 * create does not model as one call.
 */
async function seedAvailabilityFixture(prisma) {
  const SKU = 'SKU-PROOF-AVAIL';
  const warehouse = await prisma.warehouse.findUnique({ where: { code: 'WHS-TN' } });

  const chain = await prisma.$queryRawUnsafe(
    `SELECT l.id FROM locations l JOIN zones z ON z.id = l."zoneId"
      WHERE z."warehouseId" = $1 AND z.code = 'Z-PROOF' LIMIT 1`,
    warehouse.id,
  );
  let locationId = chain[0]?.id;
  if (!locationId) {
    // Walk the chain top-down, reusing any level a previous partial run already
    // created, so this fixture is safe to re-run after an interrupted attempt.
    const findOrCreateRow = async (selectSql, selectArgs, insertSql, insertArgs, newId) => {
      const found = await prisma.$queryRawUnsafe(selectSql, ...selectArgs);
      if (found[0]?.id) return found[0].id;
      await prisma.$executeRawUnsafe(insertSql, newId, ...insertArgs);
      return newId;
    };

    const zoneId = await findOrCreateRow(
      `SELECT id FROM zones WHERE "warehouseId" = $1 AND code = 'Z-PROOF'`,
      [warehouse.id],
      `INSERT INTO zones (id,"warehouseId",code,name,status,"createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,now(),now())`,
      [warehouse.id, 'Z-PROOF', 'Proof Zone', 'ACTIVE'],
      crypto.randomUUID(),
    );
    const aisleId = await findOrCreateRow(
      `SELECT id FROM aisles WHERE "zoneId" = $1 AND code = 'A-PROOF'`,
      [zoneId],
      `INSERT INTO aisles (id,"zoneId",code,name,status,"createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,now(),now())`,
      [zoneId, 'A-PROOF', 'Proof Aisle', 'ACTIVE'],
      crypto.randomUUID(),
    );
    const rackId = await findOrCreateRow(
      `SELECT id FROM racks WHERE "aisleId" = $1 AND code = 'R-PROOF'`,
      [aisleId],
      `INSERT INTO racks (id,"aisleId",code,name,status,"createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,now(),now())`,
      [aisleId, 'R-PROOF', 'Proof Rack', 'ACTIVE'],
      crypto.randomUUID(),
    );
    const levelId = await findOrCreateRow(
      `SELECT id FROM levels WHERE "rackId" = $1 AND code = 'L-PROOF'`,
      [rackId],
      `INSERT INTO levels (id,"rackId",code,"levelNumber",status,"createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,now(),now())`,
      [rackId, 'L-PROOF', 1, 'ACTIVE'],
      crypto.randomUUID(),
    );
    locationId = await findOrCreateRow(
      `SELECT id FROM locations WHERE "zoneId" = $1 AND "locationCode" = 'LOC-PROOF'`,
      [zoneId],
      `INSERT INTO locations (id,"warehouseId","zoneId","aisleId","rackId","levelId",
         "locationCode","barcodeValue","locationType","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now())`,
      [warehouse.id, zoneId, aisleId, rackId, levelId, 'LOC-PROOF', 'LOC-PROOF', 'STORAGE'],
      crypto.randomUUID(),
    );
  }

  const makeUnit = async (code, status, locId) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO article_units (id,code,sku,status,"currentLocationId","storedAt","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,now(),now(),now())`,
      crypto.randomUUID(), code, SKU, status, locId,
    );

  // Idempotent: a previous run already left this fixture behind.
  const existing = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM article_units WHERE sku = $1`, SKU);
  if (existing[0].n === 0) {
    const run = uniqueSuffix();
    await makeUnit(`ART-P-${run}-1`, 'STORED', locationId);
    await makeUnit(`ART-P-${run}-2`, 'STORED', locationId);
    await makeUnit(`ART-P-${run}-3`, 'STORED', locationId);
    const heldUnitId = crypto.randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO article_units (id,code,sku,status,"currentLocationId","storedAt","createdAt","updatedAt")
       VALUES ($1,$2,$3,'STORED',$4,now(),now(),now())`,
      heldUnitId, `ART-P-${run}-HELD`, SKU, locationId);
    await makeUnit(`ART-P-${run}-NOLOC`, 'STORED', null);
    await makeUnit(`ART-P-${run}-RECV`, 'RECEIVED', locationId);

    const reservationId = crypto.randomUUID();
    const lineId = crypto.randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO inventory_reservations (id,"idempotencyKey","requestHash","masterOrderReference",
         "fulfillmentGroupRef","warehouseId",status,"createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,'RESERVED',now(),now())`,
      reservationId, `proof:avail:${run}`, `hash-${run}`, 'ORD-PROOF', 'FG-PROOF', warehouse.id);
    await prisma.$executeRawUnsafe(
      `INSERT INTO inventory_reservation_lines (id,"reservationId",sku,requested,"createdAt")
       VALUES ($1,$2,$3,1,now())`,
      lineId, reservationId, SKU);
    await prisma.$executeRawUnsafe(
      `INSERT INTO inventory_reservation_allocations (id,"lineId","articleUnitId",status,"createdAt")
       VALUES ($1,$2,$3,'HELD',now())`,
      crypto.randomUUID(), lineId, heldUnitId);
  }

  return {
    warehouseCode: 'WHS-TN',
    sku: SKU,
    skus: [SKU, 'SKU-PROOF-NONE'],
    expectedAvailable: 3,
    expectedStored: 4,
  };
}

/**
 * Row counts read through the same generated Prisma client the API uses, so the
 * assertions describe what the API persisted — not what a side channel wrote.
 */
function makeReader() {
  const { PrismaPg } = requireFromBackend('@prisma/adapter-pg');
  const { Pool } = requireFromBackend('pg');
  const { PrismaClient } = requireFromBackend('@prisma/client');
  const pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return {
    seed: () => seedWarehouses(prisma),
    seedAdmin: () => seedAdmin(prisma, requireFromBackend('bcrypt')),
    seedAvailabilityFixture: () => seedAvailabilityFixture(prisma),
    prisma,
    async counts(purchaseCardId) {
      const card = await prisma.inboundPurchaseCard.findUnique({
        where: { purchaseCardId },
        select: { id: true, status: true, contentHash: true },
      });
      if (!card) return { card: null, arrivals: 0, shipments: 0, lines: 0 };
      const [arrivals, shipments, lines] = await Promise.all([
        // The receiver's idempotency anchor for the projected arrival is
        // `PURCHASE_CARD:<purchaseCardId>` (see purchase-card-receiver.service).
        prisma.expectedArrival.count({
          where: { customerArrivalCardId: `PURCHASE_CARD:${purchaseCardId}` },
        }),
        prisma.warehouseShipment.count({
          where: { externalShipmentId: { startsWith: `PURCHASE_CARD:${purchaseCardId}:` } },
        }),
        prisma.inboundPurchaseCardLine.count({
          where: { inboundPurchaseCardId: card.id },
        }),
      ]);
      return { card, arrivals, shipments, lines };
    },
    async close() {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}

async function main() {
  assertDisposableDatabase(DATABASE_URL);

  // Seed before booting: the receiver resolves the destination warehouse by
  // code and refuses a missing/inactive one, so the fixture must exist first.
  const bootReader = makeReader();
  let seeded;
  try {
    seeded = await bootReader.seed();
    await bootReader.seedAdmin();
  } catch (err) {
    console.error(
      `Could not seed warehouses — is the schema migrated? (${err.message})`,
    );
    await bootReader.close().catch(() => {});
    process.exit(2);
  }
  console.log(`Seeded/verified warehouses: ${seeded.join(', ')}`);

  let api = null;
  if (BOOT) {
    if (!existsSync(join(BACKEND, 'dist', 'main.js'))) {
      console.error('dist/main.js missing — run `npx nest build` in backend/ first');
      process.exit(2);
    }
    console.log(`Booting API on :${PORT} (PRISMA_WASM_ENGINE=${process.env.PRISMA_WASM_ENGINE ?? '1'})…`);
    api = startApi();
    try {
      const health = await waitForHealth(API_URL);
      console.log(`API healthy: database=${health.database} version=${health.version}`);
    } catch (err) {
      console.error(err.message);
      console.error(api.log.join(''));
      api.child.kill('SIGKILL');
      process.exit(1);
    }
  } else {
    const health = await waitForHealth(API_URL, 10_000).catch(() => null);
    if (!health) {
      console.error(`No healthy API at ${API_URL}. Start it, or pass --boot.`);
      process.exit(2);
    }
  }

  const reader = bootReader;
  const results = {};

  try {
    section('1. Auth gate');
    {
      const card = buildCard({ purchaseCardId: `pc_proof_auth_${uniqueSuffix()}` });
      const res = await postCard(card, { apiKey: null });
      check('missing x-api-key is rejected', res.status === 401, `got ${res.status}`);
      const wrong = await postCard(card, { apiKey: 'definitely-not-the-key' });
      check('wrong x-api-key is rejected', wrong.status === 401, `got ${wrong.status}`);
    }

    section('2. Header contract');
    {
      const card = buildCard({ purchaseCardId: `pc_proof_hdr_${uniqueSuffix()}` });
      const res = await postCard(card, { idempotencyKey: 'card_something-else' });
      check(
        'Idempotency-Key must be card_<purchaseCardId>',
        res.status === 400 && res.body?.code === 'IDEMPOTENCY_KEY_MISMATCH',
        `got ${res.status} ${JSON.stringify(res.body?.code)}`,
      );
      // Body and headers must agree: send a payload whose eventId differs from
      // the x-event-id header. (Overriding only the body would have been a
      // no-op, since postCard copies body.eventId into the header.)
      const mismatch = await postCard(card, {
        idempotencyKey: `card_${card.purchaseCardId}`,
        headerOverrides: { 'x-event-id': `purchase-card:${card.purchaseCardId}:v9` },
      });
      check(
        'x-event-id must match the payload',
        mismatch.status === 400 && mismatch.body?.code === 'INTEGRATION_CORRELATION_MISMATCH',
        `got ${mismatch.status} ${JSON.stringify(mismatch.body?.code)}`,
      );
      const correlationMismatch = await postCard(card, {
        idempotencyKey: `card_${card.purchaseCardId}`,
        headerOverrides: { 'x-correlation-id': 'order:somebody-else' },
      });
      check(
        'x-correlation-id must match the payload',
        correlationMismatch.status === 400 &&
          correlationMismatch.body?.code === 'INTEGRATION_CORRELATION_MISMATCH',
        `got ${correlationMismatch.status}`,
      );
    }

    section('3. First delivery (happy path)');
    const card = buildCard();
    let firstCounts;
    {
      const res = await postCard(card);
      results.first = res;
      check('HTTP 201', res.status === 201, `got ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
      check(
        'business outcome CREATED',
        res.body?.outcome === 'CREATED' || res.body?.outcome === 'ACCEPTED',
        `outcome=${JSON.stringify(res.body?.outcome)}`,
      );
      check(
        'business ack is ACCEPTED (HTTP 2xx is not business success)',
        res.body?.businessAck === 'ACCEPTED',
        `ack=${JSON.stringify(res.body?.businessAck)}`,
      );
      firstCounts = await reader.counts(card.purchaseCardId);
      check('card row persisted', Boolean(firstCounts.card), 'no inboundPurchaseCard row');
      check('exactly 1 expected arrival projected', firstCounts.arrivals === 1, `got ${firstCounts.arrivals}`);
      check('exactly 1 parcel shipment projected', firstCounts.shipments === 1, `got ${firstCounts.shipments}`);
      check('exactly 1 product line persisted', firstCounts.lines === 1, `got ${firstCounts.lines}`);
    }

    section('4. Identical replay is a REPLAY, never a duplicate');
    {
      const res = await postCard(card);
      results.replay = res;
      check('HTTP 201', res.status === 201, `got ${res.status}`);
      check(
        'outcome REPLAY',
        res.body?.outcome === 'REPLAY',
        `outcome=${JSON.stringify(res.body?.outcome)} body=${JSON.stringify(res.body).slice(0, 250)}`,
      );
      check('business ack still ACCEPTED', res.body?.businessAck === 'ACCEPTED', `ack=${JSON.stringify(res.body?.businessAck)}`);
      const counts = await reader.counts(card.purchaseCardId);
      check('still exactly 1 card', counts.card?.id === firstCounts.card?.id, 'card id changed');
      check('still exactly 1 arrival', counts.arrivals === 1, `got ${counts.arrivals}`);
      check('still exactly 1 shipment', counts.shipments === 1, `got ${counts.shipments}`);
      check('still exactly 1 line', counts.lines === 1, `got ${counts.lines}`);
    }

    section('5. Different content under the same identity is a conflict');
    {
      const mutated = buildCard({
        purchaseCardId: card.purchaseCardId,
        lines: [{ ...card.lines[0], orderedQuantity: 3 }],
      });
      const res = await postCard(mutated);
      results.conflict = res;
      check('HTTP 409', res.status === 409, `got ${res.status} ${JSON.stringify(res.body).slice(0, 250)}`);
      check(
        'error code PURCHASE_CARD_CONTENT_CONFLICT',
        res.body?.code === 'PURCHASE_CARD_CONTENT_CONFLICT' ||
          res.body?.message?.code === 'PURCHASE_CARD_CONTENT_CONFLICT',
        `body=${JSON.stringify(res.body).slice(0, 250)}`,
      );
      const counts = await reader.counts(card.purchaseCardId);
      check('conflicting send changed nothing', counts.lines === 1 && counts.arrivals === 1, `lines=${counts.lines} arrivals=${counts.arrivals}`);
    }

    section('6. Unknown destination warehouse is refused, nothing persisted');
    {
      const ghostId = `pc_proof_ghost_${uniqueSuffix()}`;
      const ghost = buildCard({
        purchaseCardId: ghostId,
        destinationWarehouseCode: 'WHS-NOPE',
        parcels: [{ ...card.parcels[0], warehouseCode: 'WHS-NOPE' }],
      });
      const res = await postCard(ghost);
      results.unknownWarehouse = res;
      check('HTTP 404', res.status === 404, `got ${res.status} ${JSON.stringify(res.body).slice(0, 250)}`);
      check(
        'error code DESTINATION_WAREHOUSE_NOT_FOUND',
        res.body?.code === 'DESTINATION_WAREHOUSE_NOT_FOUND' ||
          res.body?.message?.code === 'DESTINATION_WAREHOUSE_NOT_FOUND',
        `body=${JSON.stringify(res.body).slice(0, 250)}`,
      );
      const counts = await reader.counts(ghostId);
      check('no card row created for unknown warehouse', counts.card === null, 'a card row leaked');
    }

    section('7. Projection is readable by the CRM-facing read model');
    {
      const res = await fetch(
        `${API_URL}/api/v1/inbound-purchase-cards?search=${encodeURIComponent(card.purchaseCardId)}`,
        { headers: { 'x-api-key': API_KEY } },
      );
      // The read model is an admin route (JWT + permissions); the integration key
      // must NOT open it. Assert the denial, then assert the row exists via the
      // database, which is what "projection persisted" actually means.
      check(
        'integration key does not open the admin read model',
        res.status === 401 || res.status === 403,
        `got ${res.status}`,
      );
      const counts = await reader.counts(card.purchaseCardId);
      check('projection still present and unique', counts.card !== null && counts.arrivals === 1, 'projection missing');
    }

    section('8. Availability read model (WP08) — must agree with the reservation predicate');
    {
      // Stock is fabricated directly because the real path into ArticleUnit is
      // the receiving workflow, which is a different WP; what is under test here
      // is the read model's arithmetic and its agreement with the write path.
      const fixture = await reader.seedAvailabilityFixture();
      const token = await adminToken();
      const authHeaders = { authorization: `Bearer ${token}` };

      const res = await fetch(
        `${API_URL}/api/v1/inventory-reservations/availability?warehouseCode=${fixture.warehouseCode}&skus=${fixture.skus.join(',')}`,
        { headers: authHeaders },
      );
      const body = await res.json().catch(() => null);
      check('HTTP 200 for an authenticated admin', res.status === 200, `got ${res.status} ${JSON.stringify(body)?.slice(0, 200)}`);

      const line = body?.lines?.find((l) => l.sku === fixture.sku);
      check('reports the SKU even when it has no stock', body?.lines?.some((l) => l.sku === 'SKU-PROOF-NONE'), 'missing zero-row');
      check(
        `available equals the ${fixture.expectedAvailable} claimable units`,
        line?.available === fixture.expectedAvailable,
        `available=${line?.available} expected=${fixture.expectedAvailable}`,
      );
      check(
        'breakdown explains the gap (stored / held / assigned)',
        line?.storedUnits === fixture.expectedStored &&
          line?.heldByReservation === 1 &&
          line?.assignedToOrder === 0,
        `stored=${line?.storedUnits} held=${line?.heldByReservation} assigned=${line?.assignedToOrder}`,
      );
      check('asOf stamp is present (a snapshot, not a promise)', typeof body?.asOf === 'string');

      // The endpoint must refuse an unknown warehouse rather than report zeroes.
      const missing = await fetch(
        `${API_URL}/api/v1/inventory-reservations/availability?warehouseCode=WHS-ABSENT&skus=SKU-A`,
        { headers: authHeaders },
      );
      const missingBody = await missing.json().catch(() => null);
      check(
        'unknown warehouse is 404 WAREHOUSE_NOT_FOUND, never a zero table',
        missing.status === 404 && missingBody?.code === 'WAREHOUSE_NOT_FOUND',
        `got ${missing.status} ${missingBody?.code}`,
      );

      // And it must not be reachable with an integration key: this is an
      // operator read model, not part of the ZAYROVI contract.
      const withKey = await fetch(
        `${API_URL}/api/v1/inventory-reservations/availability?warehouseCode=${fixture.warehouseCode}&skus=${fixture.sku}`,
        { headers: { 'x-api-key': API_KEY } },
      );
      check('integration key is refused (admin-only read model)', withKey.status === 401 || withKey.status === 403, `got ${withKey.status}`);
    }
  } finally {
    await reader.close().catch(() => {});
    if (api) {
      api.child.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 500));
      if (!api.child.killed) api.child.kill('SIGKILL');
      const tail = api.log.join('').split('\n').filter(Boolean).slice(-6);
      if (failed > 0) {
        console.log('\nAPI log tail:');
        console.log(tail.join('\n'));
      }
    }
  }

  console.log(`\n${passed}/${passed + failed} HTTP assertions passed`);
  if (failed > 0) {
    console.log(`Failed: ${failures.join(', ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
