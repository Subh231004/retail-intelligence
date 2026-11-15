const { test } = require("node:test");
const assert = require("node:assert");
const { ensurePgVectorSchema } = require("../src/lib/pgvector");

test("ensurePgVectorSchema creates the vector extension and embedding_vec column", async () => {
  const sqls = [];
  const ok = await ensurePgVectorSchema(async (sql) => {
    sqls.push(sql);
  });
  assert.strictEqual(ok, true);
  assert.ok(sqls.some((s) => /CREATE EXTENSION IF NOT EXISTS vector/i.test(s)));
  assert.ok(sqls.some((s) => /ADD COLUMN IF NOT EXISTS "embedding_vec" vector\(768\)/.test(s)));
});

test("ensurePgVectorSchema returns false if extension or column SQL fails", async () => {
  const ok = await ensurePgVectorSchema(async () => {
    throw new Error("column missing");
  });
  assert.strictEqual(ok, false);
});

test("ensurePgVectorSchema still succeeds if only the HNSW index fails", async () => {
  const ok = await ensurePgVectorSchema(async (sql) => {
    if (/hnsw/i.test(sql)) throw new Error("index fail");
  });
  assert.strictEqual(ok, true);
});
