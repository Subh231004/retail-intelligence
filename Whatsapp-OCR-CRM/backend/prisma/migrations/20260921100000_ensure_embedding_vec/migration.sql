-- Idempotent: production historically used `prisma db push` which omitted this
-- column because it is not a native Prisma type. Safe to re-run.
CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE "ProductEmbedding" ADD COLUMN IF NOT EXISTS "embedding_vec" vector(768);

CREATE INDEX IF NOT EXISTS "product_embedding_vec_hnsw_idx"
  ON "ProductEmbedding" USING hnsw (embedding_vec vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
