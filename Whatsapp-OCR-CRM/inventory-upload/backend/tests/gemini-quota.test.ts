import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GeminiApiError,
  toGeminiApiError,
  withGeminiBackoff,
} from "../src/lib/gemini-retry";

// ─── GeminiApiError ─────────────────────────────────────────────────────────

test("GeminiApiError: carries status, retryable, quotaExhausted", () => {
  const e = new GeminiApiError("test", 429, false, true);
  assert.equal(e.status, 429);
  assert.equal(e.retryable, false);
  assert.equal(e.quotaExhausted, true);
  assert.equal(e.name, "GeminiApiError");
});

test("GeminiApiError: defaults quotaExhausted to false", () => {
  const e = new GeminiApiError("test", 500, true);
  assert.equal(e.quotaExhausted, false);
});

// ─── toGeminiApiError ───────────────────────────────────────────────────────

test("toGeminiApiError: quota exhaustion detected from QuotaFailure detail", () => {
  const error = {
    response: {
      status: 429,
      data: {
        error: {
          code: 429,
          message: "You exceeded your current quota",
          status: "RESOURCE_EXHAUSTED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.QuotaFailure",
              violations: [
                {
                  quotaMetric:
                    "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                  quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
                  quotaValue: "500",
                },
              ],
            },
            {
              "@type": "type.googleapis.com/google.rpc.RetryInfo",
              retryDelay: "59s",
            },
          ],
        },
      },
    },
  };
  const geminiError = toGeminiApiError(error, "test");
  assert.equal(geminiError.status, 429);
  assert.equal(geminiError.quotaExhausted, true);
  assert.equal(geminiError.retryable, false);
});

test("toGeminiApiError: quota exhaustion detected from retryDelay >= 55s", () => {
  const error = {
    response: {
      status: 429,
      data: {
        error: {
          code: 429,
          message: "Rate limited",
          status: "RESOURCE_EXHAUSTED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.RetryInfo",
              retryDelay: "60s",
            },
          ],
        },
      },
    },
  };
  const geminiError = toGeminiApiError(error, "test");
  assert.equal(geminiError.quotaExhausted, true);
  assert.equal(geminiError.retryable, false);
});

test("toGeminiApiError: quota exhaustion detected from message text", () => {
  const error = {
    response: {
      status: 429,
      data: {
        error: {
          code: 429,
          message: "You exceeded your current quota, please check your plan",
          status: "RESOURCE_EXHAUSTED",
        },
      },
    },
  };
  const geminiError = toGeminiApiError(error, "test");
  assert.equal(geminiError.quotaExhausted, true);
});

test("toGeminiApiError: transient 429 is retryable and NOT quota-exhausted", () => {
  const error = {
    response: {
      status: 429,
      data: {
        error: {
          code: 429,
          message: "Too many requests, retry after 2s",
          status: "RESOURCE_EXHAUSTED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.RetryInfo",
              retryDelay: "2s",
            },
          ],
        },
      },
    },
  };
  const geminiError = toGeminiApiError(error, "test");
  assert.equal(geminiError.quotaExhausted, false);
  assert.equal(geminiError.retryable, true);
});

test("toGeminiApiError: 401 auth error is not retryable, not quota", () => {
  const error = {
    response: {
      status: 401,
      data: {
        error: {
          code: 401,
          message: "API key not valid. Please pass a valid API key.",
          status: "UNAUTHENTICATED",
        },
      },
    },
  };
  const geminiError = toGeminiApiError(error, "test");
  assert.equal(geminiError.status, 401);
  assert.equal(geminiError.quotaExhausted, false);
  assert.equal(geminiError.retryable, false);
});

test("toGeminiApiError: 403 permission error is not retryable, not quota", () => {
  const error = {
    response: {
      status: 403,
      data: {
        error: {
          code: 403,
          message: "Permission denied",
          status: "PERMISSION_DENIED",
        },
      },
    },
  };
  const geminiError = toGeminiApiError(error, "test");
  assert.equal(geminiError.status, 403);
  assert.equal(geminiError.quotaExhausted, false);
  assert.equal(geminiError.retryable, false);
});

test("toGeminiApiError: pass-through for GeminiApiError instances", () => {
  const original = new GeminiApiError("original", 503, true, false);
  const result = toGeminiApiError(original, "test");
  assert.equal(result, original);
});

// ─── withGeminiBackoff ──────────────────────────────────────────────────────

test("withGeminiBackoff: succeeds on first attempt", async () => {
  let calls = 0;
  const result = await withGeminiBackoff(
    async () => {
      calls++;
      return "ok";
    },
    "test",
    { maxAttempts: 3, baseDelayMs: 10 }
  );
  assert.equal(result, "ok");
  assert.equal(calls, 1);
});

test("withGeminiBackoff: retries on transient 429 then succeeds", async () => {
  let calls = 0;
  const result = await withGeminiBackoff(
    async () => {
      calls++;
      if (calls < 3) {
        const err = new Error("429") as any;
        err.response = {
          status: 429,
          data: {
            error: {
              code: 429,
              message: "Rate limited",
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.RetryInfo",
                  retryDelay: "1s",
                },
              ],
            },
          },
        };
        throw err;
      }
      return "recovered";
    },
    "test",
    { maxAttempts: 5, baseDelayMs: 10, maxDelayMs: 50 }
  );
  assert.equal(result, "recovered");
  assert.equal(calls, 3);
});

test("withGeminiBackoff: stops immediately on quota exhaustion (no retry)", async () => {
  let calls = 0;
  const err = new Error("quota") as any;
  err.response = {
    status: 429,
    data: {
      error: {
        code: 429,
        message: "You exceeded your current quota",
        status: "RESOURCE_EXHAUSTED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [
              {
                quotaMetric:
                  "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                quotaValue: "500",
              },
            ],
          },
          {
            "@type": "type.googleapis.com/google.rpc.RetryInfo",
            retryDelay: "59s",
          },
        ],
      },
    },
  };

  try {
    await withGeminiBackoff(
      async () => {
        calls++;
        throw err;
      },
      "test",
      { maxAttempts: 5, baseDelayMs: 10 }
    );
    assert.fail("should have thrown");
  } catch (e: any) {
    assert.equal(e.quotaExhausted, true);
    assert.equal(e.status, 429);
    assert.equal(calls, 1, "should NOT retry on quota exhaustion");
  }
});

test("withGeminiBackoff: throws non-retryable error immediately", async () => {
  let calls = 0;
  try {
    await withGeminiBackoff(
      async () => {
        calls++;
        const err = new Error("unauthorized") as any;
        err.response = { status: 401, data: { error: { message: "Invalid key" } } };
        throw err;
      },
      "test",
      { maxAttempts: 5, baseDelayMs: 10 }
    );
    assert.fail("should have thrown");
  } catch (e: any) {
    assert.equal(e.status, 401);
    assert.equal(e.quotaExhausted, false);
    assert.equal(calls, 1, "should NOT retry on 401");
  }
});

test("withGeminiBackoff: exhausts all retries on persistent transient 429", async () => {
  let calls = 0;
  try {
    await withGeminiBackoff(
      async () => {
        calls++;
        const err = new Error("429") as any;
        err.response = {
          status: 429,
          data: {
            error: {
              code: 429,
              message: "Rate limited",
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.RetryInfo",
                  retryDelay: "1s",
                },
              ],
            },
          },
        };
        throw err;
      },
      "test",
      { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50 }
    );
    assert.fail("should have thrown");
  } catch (e: any) {
    assert.equal(e.status, 429);
    assert.equal(e.quotaExhausted, false);
    assert.equal(calls, 3, "should exhaust all retries");
  }
});
