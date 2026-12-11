import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma access for the API.
 *
 * ── Two engine paths ────────────────────────────────────────────────────────
 * Normal deployments use Prisma's native query-engine library
 * (`libquery_engine-<platform>.so.node`), which `prisma generate` downloads for
 * the host platform. That remains the default and needs no flags.
 *
 * Some CI/sandbox environments cannot reach Prisma's binary CDN, leaving that
 * `.so.node` as a 0-byte stub. The very same Rust query engine also ships
 * compiled to WebAssembly (`query_engine_bg.wasm` + wasm-bindgen glue
 * `query_engine_bg.js`) for the edge runtime, and
 * `@prisma/client/runtime/library.js` already contains a WASM engine path — it
 * fires only when the client is constructed with `{ engineWasm, adapter }` and
 * the generated client opts into `driverAdapters`. Both of those are baked into
 * `node_modules/.prisma/client/index.js` at generate time, so the opt-in is a
 * guarded, idempotent rewrite of that single generated file, performed only
 * when `PRISMA_WASM_ENGINE=1` (see `enableWasmEngine`). Queries still execute
 * in Prisma's real Rust engine; only the compilation target differs.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    if (process.env.PRISMA_WASM_ENGINE === '1') {
      enableWasmEngine();
      // `adapter` exists on the constructor's runtime options but is gated by
      // the `driverAdapters` preview flag, which `enableWasmEngine` just set.
      super({ adapter: createWasmAdapter() } as never);
    } else {
      super();
    }
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

const WASM_PATCH_MARKER = '/* prisma-wasm-loader:patched */';

/**
 * Enable Prisma's WASM query-engine path for this process.
 *
 * Idempotent. Throws if the generated client does not look like the file this
 * patch was written against, rather than silently booting a client that will
 * fail on the first query.
 */
export function enableWasmEngine(): void {
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');

  // `require.resolve('@prisma/client')` returns the package entry inside
  // `node_modules/@prisma/client/`; the *generated* client (and the wasm engine
  // this patch belongs to) lives in `node_modules/.prisma/client`. Walk up to
  // the enclosing `node_modules` rather than assuming an absolute layout.
  const packageDir = path.dirname(require.resolve('@prisma/client'));
  const nodeModulesDir = path.dirname(path.dirname(packageDir));
  const generatedDir = path.join(nodeModulesDir, '.prisma', 'client');
  const indexPath = path.join(generatedDir, 'index.js');
  const wasmPath = path.join(generatedDir, 'query_engine_bg.wasm');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`generated Prisma client not found at ${indexPath}`);
  }
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`Prisma WASM engine not found at ${wasmPath}`);
  }

  let src = fs.readFileSync(indexPath, 'utf8');
  if (src.includes(WASM_PATCH_MARKER)) return;

  const anchors = [
    'config.engineWasm = undefined',
    '"previewFeatures": []',
    'const PrismaClient = getPrismaClient(config)',
  ];
  for (const anchor of anchors) {
    const hits = src.split(anchor).length - 1;
    if (hits !== 1) {
      throw new Error(
        `Prisma WASM patch: expected exactly one ${JSON.stringify(anchor)}, found ${hits}`,
      );
    }
  }

  src = src.replace(
    '"previewFeatures": []',
    '"previewFeatures": ["driverAdapters"]',
  );
  src = src.replace(
    'config.engineWasm = undefined',
    [
      WASM_PATCH_MARKER,
      'config.engineWasm = {',
      // The wasm-bindgen glue module *is* the import namespace the linker
      // needs; Prisma's public `getRuntime()` helper is a different object and
      // lacks the `__wbindgen_*` imports (linker error: "function import
      // requires a callable").
      "  getRuntime: () => require('./query_engine_bg.js'),",
      '  getQueryEngineWasmModule: async () => {',
      "    const fs = require('node:fs');",
      "    const path = require('node:path');",
      "    const bytes = fs.readFileSync(path.join(__dirname, 'query_engine_bg.wasm'));",
      '    return new WebAssembly.Module(bytes);',
      '  },',
      '}',
    ].join('\n'),
  );
  src = src.replace(
    'const PrismaClient = getPrismaClient(config)',
    `const PrismaClient = getPrismaClient(config)\n${WASM_PATCH_MARKER}`,
  );

  fs.writeFileSync(indexPath, src);
}

/**
 * Driver adapter for the WASM path. The WASM engine never opens a socket
 * itself, so a `pg` pool carries the actual connection. `@prisma/adapter-pg`
 * is an optional dependency, loaded lazily so normal boots never require it.
 */
export function createWasmAdapter(): unknown {
  const { PrismaPg } = require('@prisma/adapter-pg');
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
  });
  return new PrismaPg(pool);
}
