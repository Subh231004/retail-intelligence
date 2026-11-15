type ExecSql = (sql: string) => Promise<unknown>;

const CREATE_EXTENSION_SQL = `CREATE EXTENSION IF NOT EXISTS vector;`;
const ADD_EMBEDDING_VEC_SQL = `ALTER TABLE "ProductEmbedding" ADD COLUMN IF NOT EXISTS "embedding_vec" vector(768);`;
const CREATE_HNSW_INDEX_SQL = `CREATE INDEX IF NOT EXISTS "product_embedding_vec_hnsw_idx"
  ON "ProductEmbedding" USING hnsw (embedding_vec vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);`;

/**
 * Production uses `prisma db push`, which follows schema.prisma and historically
 * omitted pgvector's embedding_vec column. This keeps the extension, column,
 * and HNSW index present even when migrations were never applied.
 */
export async function ensurePgVectorSchema(exec: ExecSql): Promise<boolean> {
  try {
    await exec(CREATE_EXTENSION_SQL);
    await exec(ADD_EMBEDDING_VEC_SQL);
  } catch {
    return false;
  }

  try {
    await exec(CREATE_HNSW_INDEX_SQL);
  } catch {
    // Sequential scan still works without HNSW.
  }

  return true;
}
