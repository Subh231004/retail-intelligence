import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  approveBatchRows,
  ApproveTransactionAbortedError,
  extractValidatedQuantity,
  extractSkuFromMerged,
  ApproveRowInput,
} from "../src/services/inventory-batch-approve.service";

// ─── In-memory mock of the Prisma transaction client ────────────────────────
// Only the methods used by approveBatchRows are implemented.

interface MockInventory {
  id: string;
  tenantId: string;
  name: string;
  unit: string | null;
  category: string | null;
  currentRate: number | null;
  stock: number;
  aliases: string[];
  searchText: string;
}
interface MockMarker {
  batchId: string;
  itemId: string;
  tenantId: string;
  inventoryId: string;
  productName: string;
  quantity: number | null;
}

class MockTx {
  inventoryStore: MockInventory[] = [];
  markers: MockMarker[] = [];
  // optional: fail the Nth marker create (to simulate a P2002 conflict)
  failMarkerCreateAt: number | null = null;
  markerCreateCalls = 0;
  constructor() {
    this.inventoryStore = [];
    this.markers = [];
  }
  // inventoryUploadApproval
  inventoryUploadApproval = {
    findUnique: async ({ where }: any) => {
      const k = where.batchId_itemId_tenantId;
      const m = this.markers.find(
        (x) =>
          x.batchId === k.batchId &&
          x.itemId === k.itemId &&
          x.tenantId === k.tenantId
      );
      return m ? { ...m } : null;
    },
    create: async ({ data }: any) => {
      this.markerCreateCalls++;
      if (this.failMarkerCreateAt != null && this.markerCreateCalls === this.failMarkerCreateAt) {
        const err: any = new Error("mock constraint failure");
        err.code = "P2002";
        throw err;
      }
      const m: MockMarker = { ...data };
      this.markers.push(m);
      return { ...m };
    },
  };
  // inventory
  inventory = {
    findFirst: async ({ where, select }: any): Promise<any> => {
      const found = this.inventoryStore.find((x) => {
        if (where.id && x.id !== where.id) return false;
        if (where.tenantId && x.tenantId !== where.tenantId) return false;
        if (where.name && x.name !== where.name) return false;
        return true;
      });
      if (!found) return null;
      return pickSelect(found, select);
    },
    create: async ({ data }: any) => {
      const inv: MockInventory = {
        id: `inv-${this.inventoryStore.length + 1}-${Math.random().toString(36).slice(2, 8)}`,
        tenantId: data.tenantId,
        name: data.name,
        unit: data.unit ?? null,
        category: data.category ?? null,
        currentRate: data.currentRate ?? null,
        stock: data.stock ?? 0,
        aliases: (data.aliases as string[]) ?? [],
        searchText: data.searchText ?? "",
      };
      this.inventoryStore.push(inv);
      return { ...inv };
    },
    update: async ({ where, data }: any) => {
      const idx = this.inventoryStore.findIndex((x) => x.id === where.id);
      assert.ok(idx >= 0, `update: inventory ${where.id} not found`);
      const inv = this.inventoryStore[idx];
      if (data.aliases !== undefined) inv.aliases = data.aliases;
      if (data.searchText !== undefined) inv.searchText = data.searchText;
      if (data.stock !== undefined) {
        if (typeof data.stock === "number") inv.stock = data.stock;
        else if (data.stock.increment !== undefined) inv.stock += data.stock.increment;
        else if (data.stock.decrement !== undefined) inv.stock -= data.stock.decrement;
      }
      return { ...inv };
    },
  };
}

function pickSelect(obj: any, select: any): any {
  if (!select) return { ...obj };
  const out: any = {};
  for (const k of Object.keys(select)) {
    if (k in obj && select[k]) out[k] = obj[k];
  }
  return out;
}

/**
 * Simulates Prisma `$transaction`: runs `fn(tx)` against the mock, committing
 * staged writes on success and DISCARDING them if the callback throws — exactly
 * like the controller's real all-or-nothing transaction.
 */
async function runInTransaction<T>(tx: MockTx, fn: (t: MockTx) => Promise<T>): Promise<T> {
  const invBackup = tx.inventoryStore.map((i) => ({ ...i }));
  const markBackup = tx.markers.map((m) => ({ ...m }));
  const markerCallsBackup = tx.markerCreateCalls;
  try {
    return await fn(tx);
  } catch (e) {
    tx.inventoryStore.length = 0;
    tx.inventoryStore.push(...invBackup);
    tx.markers.length = 0;
    tx.markers.push(...markBackup);
    tx.markerCreateCalls = markerCallsBackup;
    throw e;
  }
}

const TENANT = "tenant-1";
const BATCH = "batch-1";

function mkItem(id: string, rawName: string): any {
  return {
    id,
    tenantId: TENANT,
    status: "pending",
    raw: { fileName: "x.pdf", text: rawName },
    extracted: { name: rawName, quantity: null, unit: null },
    resolved: null,
  };
}

function mkRow(
  itemId: string,
  opts: {
    resultName?: string;
    stock?: number | null;
    unit?: string;
    rate?: number | null;
    category?: string | null;
    linkInventoryId?: string | null;
    aliases?: string[];
    merged?: Record<string, unknown>;
  } = {}
): ApproveRowInput {
  const name = opts.resultName ?? `Product ${itemId}`;
  return {
    batchId: BATCH,
    item: mkItem(itemId, name),
    merged: opts.merged ?? {},
    finalName: name,
    finalUnit: opts.unit ?? "pcs",
    finalCategory: opts.category ?? null,
    finalRate: opts.rate ?? null,
    finalStock: opts.stock === undefined ? 10 : opts.stock,
    linkInventoryId: opts.linkInventoryId,
    generatedAliases: opts.aliases ?? [],
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("inventory-batch-approve.service", () => {
  it("1. approve single item (approveItem path): creates a product and marker in one tx", async () => {
    const tx = new MockTx();
    const out = await approveBatchRows(tx, TENANT, [mkRow("i1", { resultName: "Widget A" })]);
    assert.equal(out.committed, true);
    assert.equal(out.approved.length, 1);
    assert.equal(out.rowErrors.length, 0);
    assert.equal(out.approved[0].alreadyProcessed, false);
    assert.equal(tx.inventoryStore.length, 1);
    assert.equal(tx.inventoryStore[0].name, "Widget A");
    assert.equal(tx.markers.length, 1);
  });

  it("2. approve-selected success: multiple distinct rows -> multiple products", async () => {
    const tx = new MockTx();
    const out = await approveBatchRows(tx, TENANT, [
      mkRow("i1", { resultName: "Alpha" }),
      mkRow("i2", { resultName: "Beta" }),
      mkRow("i3", { resultName: "Gamma" }),
    ]);
    assert.equal(out.committed, true);
    assert.equal(out.approved.length, 3);
    assert.equal(tx.inventoryStore.length, 3);
    assert.deepEqual(tx.inventoryStore.map((i) => i.name).sort(), ["Alpha", "Beta", "Gamma"]);
    assert.equal(tx.markers.length, 3);
  });

  it("3. approve-all success: batch of all pending rows commits fully", async () => {
    const tx = new MockTx();
    const rows = Array.from({ length: 5 }, (_, i) => mkRow(`id${i}`, { resultName: `Item ${i}` }));
    const out = await approveBatchRows(tx, TENANT, rows);
    assert.equal(out.committed, true);
    assert.equal(out.approved.length, 5);
    assert.equal(tx.markers.length, 5);
  });

  it("4. all rows succeed: every valid row is committed", async () => {
    const tx = new MockTx();
    const out = await approveBatchRows(tx, TENANT, [
      mkRow("a", { resultName: "One", stock: 5 }),
      mkRow("b", { resultName: "Two", stock: 7 }),
      mkRow("c", { resultName: "Three", stock: 9 }),
    ]);
    assert.equal(out.committed, true);
    assert.equal(out.rowErrors.length, 0);
    assert.equal(out.approved.length, 3);
  });

  it("5. one invalid row (missing qty): row-level validation error; others still commit", async () => {
    const tx = new MockTx();
    const out = await approveBatchRows(tx, TENANT, [
      mkRow("good", { resultName: "Good", stock: 4 }),
      mkRow("bad", { resultName: "Bad", stock: null }),
      mkRow("ok2", { resultName: "Ok2", stock: 6 }),
    ]);
    assert.equal(out.committed, true);
    assert.equal(out.approved.length, 2);
    assert.equal(out.rowErrors.length, 1);
    assert.equal(out.rowErrors[0].itemId, "bad");
    assert.equal(out.rowErrors[0].code, "INVALID_QUANTITY");
    // No stock-0 product is ever written for the invalid row.
    assert.ok(!tx.inventoryStore.some((i) => i.name === "Bad"));
    assert.equal(tx.markers.length, 2);
  });

  it("6. duplicate aliases merge harmlessly for same product", async () => {
    const tx = new MockTx();
    const out = await approveBatchRows(tx, TENANT, [
      mkRow("i1", { resultName: "Widget", aliases: ["w1", "w2"] }),
      mkRow("i2", { resultName: "Widget", aliases: ["w2", "w3"] }),
    ]);
    assert.equal(out.committed, true);
    assert.equal(out.approved.length, 2);
    assert.equal(tx.inventoryStore.length, 1); // one product, not two
    assert.equal(tx.inventoryStore[0].stock, 20); // 10 + 10 additive
    assert.deepEqual(new Set(tx.inventoryStore[0].aliases), new Set(["w1", "w2", "w3"]));
  });

  it("7. duplicate SKU/code does not create duplicate products", async () => {
    const tx = new MockTx();
    const out = await approveBatchRows(tx, TENANT, [
      mkRow("i1", { resultName: "SKU-Item", merged: { sku: "SKU-900" } }),
      mkRow("i2", { resultName: "SKU-Item", merged: { sku: "SKU-900" } }),
    ]);
    assert.equal(out.committed, true);
    assert.equal(tx.inventoryStore.length, 1);
    assert.equal(tx.inventoryStore[0].stock, 20);
    let sku = extractSkuFromMerged({ sku: "SKU-900" });
    assert.equal(sku, "SKU-900");
  });

  it("8. multiple rows mapping to same product increment additively (no overwrite)", async () => {
    const tx = new MockTx();
    await approveBatchRows(tx, TENANT, [
      mkRow("i1", { resultName: "Combo", stock: 10 }),
      mkRow("i2", { resultName: "Combo", stock: 25 }),
      mkRow("i3", { resultName: "Combo", stock: 5 }),
    ]);
    assert.equal(tx.inventoryStore.length, 1);
    assert.equal(tx.inventoryStore[0].stock, 40);
  });

  it("9. additive stock on existing same-name product (increment, not overwrite)", async () => {
    const tx = new MockTx();
    await tx.inventory.create({
      data: {
        tenantId: TENANT,
        name: "Existing",
        aliases: ["ex"],
        stock: 50,
        unit: "pcs",
        searchText: "existing",
      },
    });
    const out = await approveBatchRows(tx, TENANT, [
      mkRow("newrow", { resultName: "Existing", stock: 13 }),
    ]);
    assert.equal(out.approved[0].linkedToExisting, true);
    assert.equal(out.approved[0].linkedInventoryName, "Existing");
    assert.equal(tx.inventoryStore.find((i) => i.name === "Existing")!.stock, 63);
  });

  it("10. retry is idempotent: second call is alreadyProcessed, no double increment", async () => {
    const tx = new MockTx();
    const rows = [mkRow("i1", { resultName: "Dup" })];
    const first = await approveBatchRows(tx, TENANT, rows);
    assert.equal(first.approved[0].alreadyProcessed, false);
    assert.equal(tx.inventoryStore[0].stock, 10);

    const second = await approveBatchRows(tx, TENANT, rows);
    assert.equal(second.approved.length, 1);
    assert.equal(second.approved[0].alreadyProcessed, true, "retry must be idempotent");
    assert.equal(second.approved[0].inventoryId, tx.inventoryStore[0].id);
    assert.equal(tx.inventoryStore[0].stock, 10, "stock must NOT increment again on retry");
    assert.equal(tx.markers.length, 1);
  });

  it("11. real DB conflict aborts whole transaction (ApproveTransactionAbortedError)", async () => {
    const tx = new MockTx();
    const rows = [
      mkRow("ok1", { resultName: "SafeOne" }),
      mkRow("ok2", { resultName: "SafeTwo" }),
    ];
    // Fail the second row's marker create to force a P2002 rollback.
    tx.failMarkerCreateAt = 2;
    await assert.rejects(
      () => runInTransaction(tx, (t) => approveBatchRows(t, TENANT, rows)),
      (e: any) =>
        e instanceof ApproveTransactionAbortedError &&
        e.rowErrors.length >= 1 &&
        e.rowErrors.some((r: any) => r.code === "P2002")
    );
    // Nothing durable was written because the tx is rolled back.
    assert.equal(tx.markers.length, 0);
    assert.equal(tx.inventoryStore.length, 0);
  });

  it("12. success response exposes committed:true with approved count/details (frontend success contract)", async () => {
    const tx = new MockTx();
    const out = await approveBatchRows(tx, TENANT, [mkRow("x1", { resultName: "Resp" })]);
    assert.equal(out.committed, true);
    assert.equal(out.approved.length, 1);
    const a = out.approved[0];
    assert.equal(typeof a.inventoryId, "string");
    assert.equal(a.resolved.name, "Resp");
    // The controller builds the toast from approvedCount + errors — both derivable.
    assert.equal(a.quantity, 10);
  });

  it("13. rolled-back/failure response: no committed write survives (all-or-nothing)", async () => {
    const tx = new MockTx();
    // Fail the second marker create with a non-P2002 DB error.
    tx.failMarkerCreateAt = 2;
    await assert.rejects(() =>
      runInTransaction(tx, (t) =>
        approveBatchRows(t, TENANT, [
          mkRow("a", { resultName: "A" }),
          mkRow("b", { resultName: "B" }),
        ])
      )
    );
    // The transaction abort must leave NO durable marker or product behind —
    // i.e. the backend can safely tell the frontend "nothing was committed".
    assert.equal(tx.markers.length, 0);
    assert.equal(tx.inventoryStore.length, 0);
  });

  it("14. no false-failure contract: committed rows never surface as a failure (marker ensures idempotent re-approval succeeds)", async () => {
    const tx = new MockTx();
    const rows = [mkRow("f1", { resultName: "Once", stock: 3 })];
    const first = await approveBatchRows(tx, TENANT, rows);
    assert.equal(first.committed, true);
    assert.equal(first.approved.length, 1);
    // A retry (e.g. client timeout that merely interrupted before showing success)
    // must NOT error or double-write — it reports alreadyProcessed success.
    const retry = await approveBatchRows(tx, TENANT, rows);
    assert.equal(retry.approved[0].alreadyProcessed, true);
    assert.equal(tx.inventoryStore[0].stock, 3);
    // extractValidatedQuantity never writes stock 0.
    assert.equal(extractValidatedQuantity({ quantity: 0 }), null);
    assert.equal(extractValidatedQuantity({ quantity: "abc" }), null);
    assert.equal(extractValidatedQuantity({ qty: 12 }), 12);
  });
});
