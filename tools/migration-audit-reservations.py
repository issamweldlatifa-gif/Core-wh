#!/usr/bin/env python3
"""
WP09 migration audit — textual, offline, no database.

The status document (docs/integrations/whs-only-wp00-wp14-status-plan.md) asks
for "Inspect SQL migration and generated Prisma diff; never run production
migration." A `prisma migrate diff` needs the schema engine binary, which this
workspace cannot download. This script does the part that *is* checkable
offline: it asserts that the additive reservation migration matches the Prisma
schema and that it cannot destroy existing data.

It is deliberately a set of explicit invariants rather than a schema parser —
if someone adds a destructive statement, drops a column, or lets the migration
drift from schema.prisma, the relevant line turns FAIL and the exit code is 1.

Exit codes: 0 = all invariants hold, 1 = at least one invariant failed.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = (
    ROOT
    / "backend/prisma/migrations/20261211150000_inventory_reservations/migration.sql"
)
SCHEMA = ROOT / "backend/prisma/schema.prisma"


def audit() -> list[tuple[str, bool]]:
    sql = MIGRATION.read_text(encoding="utf-8")
    schema = SCHEMA.read_text(encoding="utf-8")
    checks: list[tuple[str, bool]] = []

    # --- tables exist and are additive -------------------------------
    for table in (
        "inventory_reservations",
        "inventory_reservation_lines",
        "inventory_reservation_allocations",
    ):
        checks.append(
            (f'table "{table}" created', f'CREATE TABLE "{table}"' in sql)
        )

    # --- enums: every schema value appears in the migration ----------
    for value in ("RESERVED", "PARTIALLY_FULFILLED", "FULFILLED", "RELEASED", "EXPIRED"):
        checks.append((f"reservation status {value}", f"'{value}'" in sql))
    for value in ("HELD", "CONSUMED", "RELEASED"):
        checks.append((f"allocation status {value}", f"'{value}'" in sql))

    # --- audit enum additions exist in BOTH schema and migration -----
    for action in (
        "INVENTORY_RESERVED",
        "INVENTORY_RESERVATION_RELEASED",
        "INVENTORY_RESERVATION_CONSUMED",
    ):
        checks.append((f"schema declares {action}", action in schema))
        checks.append((f"migration adds {action}", f"'{action}'" in sql))
    checks.append(
        (
            "audit enum values added idempotently",
            sql.count("ADD VALUE IF NOT EXISTS") == 3,
        )
    )

    # --- the guards that make oversell impossible --------------------
    checks.append(
        (
            "idempotency key is unique",
            'CREATE UNIQUE INDEX "inventory_reservations_idempotencyKey_key"' in sql,
        )
    )
    checks.append(
        (
            "one active allocation per article unit (partial unique)",
            'WHERE "status" IN (\'HELD\', \'CONSUMED\')' in sql,
        )
    )
    checks.append(
        (
            "requested quantity cannot be zero or negative",
            'CHECK ("requested" > 0)' in sql,
        )
    )

    # --- referential integrity choices match the service -------------
    checks.append(
        (
            "releasing a warehouse is blocked while reservations exist",
            'REFERENCES "warehouses"("id") ON DELETE RESTRICT' in sql,
        )
    )
    checks.append(
        (
            "an allocated article unit cannot be deleted",
            'REFERENCES "article_units"("id") ON DELETE RESTRICT' in sql,
        )
    )
    checks.append(
        (
            "deleting a reservation cascades only to its own lines",
            'REFERENCES "inventory_reservations"("id") ON DELETE CASCADE' in sql,
        )
    )

    # --- nothing destructive -----------------------------------------
    destructive = re.search(r"\bDROP\s+(TABLE|COLUMN|TYPE)\b", sql, re.IGNORECASE)
    checks.append(("no DROP TABLE / COLUMN / TYPE", destructive is None))
    checks.append(
        (
            "no unconditional ALTER of existing columns",
            not re.search(r"ALTER\s+TABLE\s+\"(?!inventory_)", sql, re.IGNORECASE),
        )
    )

    # --- schema and migration agree on the column names --------------
    for column in (
        "idempotencyKey",
        "requestHash",
        "masterOrderReference",
        "fulfillmentGroupRef",
        "warehouseId",
        "status",
        "expiresAt",
        "releasedAt",
        "createdBy",
    ):
        checks.append((f"schema has {column}", column in schema))
        checks.append((f"migration has {column}", f'"{column}"' in sql))

    return checks


def main() -> int:
    if not MIGRATION.exists():
        print(f"FAIL: migration not found at {MIGRATION}", file=sys.stderr)
        return 1
    checks = audit()
    failed = [name for name, ok in checks if not ok]
    for name, ok in checks:
        print(f"{'  OK   ' if ok else '  FAIL '}{name}")
    print()
    print(f"{len(checks) - len(failed)}/{len(checks)} invariants hold")
    if failed:
        print("\nFAILED:", file=sys.stderr)
        for name in failed:
            print(f"  - {name}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
