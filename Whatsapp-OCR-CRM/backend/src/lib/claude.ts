import axios from "axios";
import fs from "fs/promises";
import path from "path";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { GeminiApiError, withGeminiBackoff } from "./gemini-retry";

const GEMINI_TEXT_MODEL = env.GEMINI_TEXT_MODEL;
const LOG_ENABLED = env.NODE_ENV === "development";

function getOpenRouterModel(raw: string): string {
  return raw.includes("/") ? raw : `google/${raw}`;
}

function requireApiKey(): { key: string; viaOpenRouter: boolean } {
  const openRouterKey = env.OPENROUTER_API_KEY;
  if (openRouterKey && !openRouterKey.includes("placeholder")) {
    return { key: openRouterKey, viaOpenRouter: true };
  }
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey || apiKey.includes("placeholder")) {
    throw new GeminiApiError("GEMINI_API_KEY is not configured", undefined, false);
  }
  return { key: apiKey, viaOpenRouter: false };
}

function requireGeminiKey(): string {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey || apiKey.includes("placeholder")) {
    throw new GeminiApiError("GEMINI_API_KEY is not configured", undefined, false);
  }
  return apiKey;
}

function appendGeminiLog(chunk: string): void {
  if (!LOG_ENABLED) return;
  const logFilePath = path.join(process.cwd(), "logs", "gemini_io.log");
  void fs.mkdir(path.dirname(logFilePath), { recursive: true })
    .then(() => fs.appendFile(logFilePath, chunk, "utf8"))
    .catch(() => {});
}

async function callGeminiDirectText(
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number = 4096
): Promise<string> {
  const { key: apiKey, viaOpenRouter } = requireApiKey();

  appendGeminiLog(
    `\n=== ${viaOpenRouter ? "OPENROUTER" : "GEMINI"} DIRECT TEXT CALL ${new Date().toISOString()} ===\n` +
      `MODEL: ${viaOpenRouter ? getOpenRouterModel(GEMINI_TEXT_MODEL) : GEMINI_TEXT_MODEL} via ${viaOpenRouter ? "OpenRouter" : "Direct Gemini"}\n` +
      `SYSTEM PROMPT:\n${systemPrompt}\n` +
      `USER PROMPT:\n${userPrompt}\n` +
      `----------------------------------------\n`
  );

  if (viaOpenRouter) {
    const model = getOpenRouterModel(GEMINI_TEXT_MODEL);
    try {
      const response = await withGeminiBackoff(
        () =>
          axios.post(
            "https://openrouter.ai/api/v1/chat/completions",
            {
              model,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: userPrompt },
              ],
              temperature: 0.1,
              // Cap output tokens: without this OpenRouter defaults to the model's max
              // (65535) and rejects the request when the account lacks credits for it.
              // Kept small (extraction JSON is compact) to stay affordable on low balances.
              // Callers with large outputs (document item parsing) pass a higher cap.
              max_tokens: maxTokens,
            },
            {
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
                "HTTP-Referer": env.FRONTEND_URL,
                "X-Title": "Retail Intelligence",
              },
              timeout: 60000,
            }
          ),
        "Gemini text via OpenRouter"
      );
      const rawContent = response.data?.choices?.[0]?.message?.content;
      // Providers sometimes return content as an array of parts (or an empty
      // array) instead of a string — normalize before the empty check so a
      // non-string payload can never slip through as a bogus "success".
      const content = (
        Array.isArray(rawContent)
          ? rawContent.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("")
          : rawContent
      );
      if (!content || !String(content).trim()) {
        throw new GeminiApiError("Empty response from OpenRouter API", undefined, false);
      }
      appendGeminiLog(`RAW RESPONSE:\n${content}\n============================================================\n`);
      return content;
    } catch (error: any) {
      appendGeminiLog(
        `ERROR: ${error.message}\n` +
          (error.response?.data ? `RESPONSE DATA: ${JSON.stringify(error.response.data)}\n` : "") +
          `============================================================\n`
      );
      throw error;
    }
  }

  const requestBody = {
    systemInstruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      temperature: 0.1,
    },
  };

  try {
    const response = await withGeminiBackoff(
      () =>
        axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TEXT_MODEL}:generateContent?key=${apiKey}`,
          requestBody,
          {
            headers: { "Content-Type": "application/json" },
            timeout: 60000,
          }
        ),
      "Gemini text"
    );

    const content = response.data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!content) {
      throw new GeminiApiError("Empty response from Gemini API", undefined, false);
    }

    appendGeminiLog(
      `RAW RESPONSE:\n${content}\n` +
        `============================================================\n`
    );

    return content;
  } catch (error: any) {
    appendGeminiLog(
      `ERROR: ${error.message}\n` +
        (error.response?.data ? `RESPONSE DATA: ${JSON.stringify(error.response.data)}\n` : "") +
        `============================================================\n`
    );
    throw error;
  }
}

export async function getStructuredData(
  systemPrompt: string,
  userPrompt: string,
  options?: { maxTokens?: number }
): Promise<string> {
  logger.info("LLM: Querying Gemini API...");
  return callGeminiDirectText(systemPrompt, userPrompt, options?.maxTokens ?? 4096);
}
