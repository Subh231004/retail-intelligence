import axios from "axios";
import FormData from "form-data";
import { env } from "../config/env";
import { logger } from "../utils/logger";

export class VoiceTooLongError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceTooLongError";
  }
}

export class VoiceTooQuietError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceTooQuietError";
  }
}

export interface TranscribeResult {
  lang: string;
  transcript: string;
  english: string;
}

// 2 min cap — WhatsApp voice up to 5 min, we cap as requested
const MAX_VOICE_SECONDS = 120;
const MAX_VOICE_BYTES = 8 * 1024 * 1024; // 8 MB guard

function estimateDurationSeconds(buffer: Buffer, mime: string): number | null {
  const bytes = buffer.length;
  if (bytes < 500) return null;
  // Opus/ogg ~ 12kbps avg, webm similar, mp3 ~16kbps
  const kbps = mime.includes("mp3") || mime.includes("mpeg") ? 16 : 12;
  return bytes / ((kbps * 1000) / 8);
}

function isHallucinatedTranscript(transcript: string): boolean {
  const t = transcript.trim().toLowerCase();
  if (!t) return true;
  // Single filler words Whisper hallucinates on noise/silence
  const fillers = new Set(["and", "um", "uh", "hmm", "hello", "hi", "thanks", "thank you", ".", ""]);
  if (fillers.has(t)) return true;
  if (t.length <= 2) return true;
  // Very short + no product noun (reuse product-noun heuristic)
  if (t.split(/\s+/).length === 1 && t.length < 6) return true;
  return false;
}

async function preprocessVoiceBuffer(
  buffer: Buffer,
  mimeType: string
): Promise<{ buffer: Buffer; mimeType: string; normalized: boolean }> {
  // Backend-only loudness normalize without frontend change.
  // Try ffmpeg-static if available (bundled binary, no system ffmpeg needed).
  // Filters: loudnorm to -16 LUFS, highpass to cut rumble, afftdn light denoise, resample to 16k mono PCM (Whisper-optimal).
  // If ffmpeg unavailable or fails, return original.
  try {
    // Lazy require so missing dep doesn't crash boot
    let ffmpegPath: string | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      ffmpegPath = require("ffmpeg-static") as string;
    } catch {}
    if (!ffmpegPath) {
      const { execSync } = require("child_process");
      try { execSync("ffmpeg -version", { stdio: "ignore" }); ffmpegPath = "ffmpeg"; } catch { ffmpegPath = null; }
    }
    if (!ffmpegPath) return { buffer, mimeType, normalized: false };

    const fs = await import("fs");
    const path = await import("path");
    const os = await import("os");
    const { spawn } = await import("child_process");

    const tmpDir = os.tmpdir();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const inExt = mimeType.includes("webm") ? "webm" : mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp3") ? "mp3" : "m4a";
    const inPath = path.join(tmpDir, `voice-${id}.${inExt}`);
    const outPath = path.join(tmpDir, `voice-${id}-norm.wav`);
    fs.writeFileSync(inPath, buffer);

    const args = [
      "-y",
      "-i", inPath,
      "-af", "loudnorm=I=-16:TP=-1.5:LRA=11,highpass=f=200,afftdn=nr=12:nf=-25:tn=1",
      "-ac", "1",
      "-ar", "16000",
      "-c:a", "pcm_s16le",
      outPath,
    ];

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath!, args, { stdio: "ignore" });
      let done = false;
      const timer = setTimeout(() => { if (!done) { try { proc.kill(); } catch {} reject(new Error("ffmpeg timeout")); } }, 10000);
      proc.on("error", (e) => { clearTimeout(timer); reject(e); });
      proc.on("close", (code) => { clearTimeout(timer); done = true; code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`)); });
    });

    if (!fs.existsSync(outPath)) throw new Error("ffmpeg produced no output");
    const outBuf = fs.readFileSync(outPath);
    // Cleanup
    try { fs.unlinkSync(inPath); } catch {}
    try { fs.unlinkSync(outPath); } catch {}
    if (outBuf.length < 1000) throw new Error("normalized output too small");
    logger.info(`Voice preprocess: ${buffer.length} → ${outBuf.length} bytes (ffmpeg loudnorm 16k mono)`);
    return { buffer: outBuf, mimeType: "audio/wav", normalized: true };
  } catch (e: any) {
    logger.warn(`Voice preprocess skipped/fallback: ${e?.message || e}`);
    return { buffer, mimeType, normalized: false };
  }
}

export async function transcribeVoiceOpenRouter(
  buffer: Buffer,
  mimeType: string = "audio/ogg"
): Promise<TranscribeResult> {
  if (buffer.length > MAX_VOICE_BYTES) {
    throw new VoiceTooLongError(`Voice file too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB). Max 8 MB / 2 min.`);
  }
  const est = estimateDurationSeconds(buffer, mimeType);
  if (est !== null && est > MAX_VOICE_SECONDS) {
    throw new VoiceTooLongError(`Voice too long (~${Math.round(est)}s). Max ${MAX_VOICE_SECONDS}s / 2 min.`);
  }
  // Early gate for near-silence / noise-only captures — prevents Whisper hallucination ("and")
  if (buffer.length < 4000) {
    throw new VoiceTooQuietError("Voice too short or silent — please hold mic close and speak clearly, then re-record.");
  }
  // Backend-only normalization (no frontend change): loudnorm + denoise + 16k mono
  let workingBuffer = buffer;
  let workingMime = mimeType;
  const pre = await preprocessVoiceBuffer(buffer, mimeType);
  workingBuffer = pre.buffer;
  workingMime = pre.mimeType;
  if (pre.normalized) {
    logger.info(`Voice normalized: ${buffer.length} (${mimeType}) → ${workingBuffer.length} (${workingMime})`);
  }

  const apiKey = env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY not configured — voice transcription unavailable");
  }
  const model = env.OPENROUTER_WHISPER_MODEL || "openai/whisper-large-v3";

  const form = new FormData();
  const ext = workingMime.includes("wav") ? "wav" : workingMime.includes("webm") ? "webm" : workingMime.includes("ogg") ? "ogg" : workingMime.includes("mp3") || workingMime.includes("mpeg") ? "mp3" : workingMime.includes("mp4") || workingMime.includes("m4a") ? "m4a" : "webm";
  form.append("file", workingBuffer, { filename: `voice.${ext}`, contentType: workingMime });
  form.append("model", model);
  // Hint language to reduce hallucination on low-SNR Hindi/English mix
  // OpenRouter Whisper accepts `language` param — ignored if unsupported, so safe to send.
  // We use `en` default but allow auto-detect to prevail; `prompt` improves product-noun recall.
  try { (form as any).append("language", "en"); } catch {}
  try { (form as any).append("prompt", "Indian retail order: wire, pipe, pen, paper, pcs, ream, box, coil, switch, holder, tape, light, cable"); } catch {}

  let transcript = "";
  let lang = "unknown";
  try {
    const res = await axios.post("https://openrouter.ai/api/v1/audio/transcriptions", form, {
      headers: {
        ...form.getHeaders(),
        Authorization: `Bearer ${apiKey}`,
        "HTTP-Referer": env.FRONTEND_URL,
        "X-Title": "Retail Intelligence Voice",
      },
      timeout: 60000,
    });
    transcript = (res.data?.text || res.data?.transcript || "").trim();
    lang = (res.data?.language || res.data?.lang || "unknown").trim() || "unknown";
    if (!transcript) throw new Error("Empty transcript from OpenRouter");
    logger.info(`Whisper transcript: lang=${lang} len=${transcript.length} "${transcript.slice(0, 120)}" normalized=${pre.normalized}`);
    if (isHallucinatedTranscript(transcript)) {
      throw new VoiceTooQuietError(`Voice too quiet or unclear — heard "${transcript.trim()}" — please hold mic close, speak louder and try again.`);
    }
  } catch (err: any) {
    if (err instanceof VoiceTooQuietError) throw err;
    const msg = err?.response?.data ? JSON.stringify(err.response.data).slice(0, 500) : err.message;
    logger.error(`OpenRouter STT failed: ${msg}`);
    throw new Error(`Voice transcription failed: ${msg}`);
  }

  // If already English-ish, skip translate
  const isEnglish = lang.toLowerCase().startsWith("en");
  if (isEnglish) {
    return { lang, transcript, english: transcript };
  }

  // Translate to English via OpenRouter (same gemini-2.5-flash model, single key) — preserves numbers/units
  const openRouterKey = env.OPENROUTER_API_KEY;
  const geminiKey = env.GEMINI_API_KEY;
  // Prefer OpenRouter if available (unified billing), fallback to direct Gemini
  if (openRouterKey) {
    try {
      const rawModel = env.GEMINI_TEXT_MODEL || "gemini-2.5-flash";
      const openRouterModel = rawModel.includes("/") ? rawModel : `google/${rawModel}`;
      const prompt = `Translate the following customer order text to English. Keep product names, quantities, units, numbers exactly. If already English, return as-is. Return ONLY the translated text, no JSON.\n\nText:\n${transcript}`;
      const res = await axios.post(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          model: openRouterModel,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.0,
          max_tokens: 2048,
        },
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${openRouterKey}`,
            "HTTP-Referer": env.FRONTEND_URL,
            "X-Title": "Retail Intelligence Voice Translate",
          },
          timeout: 30000,
        }
      );
      const english = res.data?.choices?.[0]?.message?.content?.trim() || transcript;
      return { lang, transcript, english };
    } catch (err: any) {
      const msg = err?.response?.data ? JSON.stringify(err.response.data).slice(0, 400) : err.message;
      logger.warn(`OpenRouter translate failed, falling back to direct Gemini: ${msg}`);
      // fall through to direct Gemini if available
    }
  }
  if (!geminiKey) {
    logger.warn("GEMINI_API_KEY not set and OpenRouter translate failed — returning original transcript without translation");
    return { lang, transcript, english: transcript };
  }
  try {
    const geminiModel = env.GEMINI_TEXT_MODEL || "gemini-2.5-flash";
    const prompt = `Translate the following customer order text to English. Keep product names, quantities, units, numbers exactly. If already English, return as-is. Return ONLY the translated text, no JSON.\n\nText:\n${transcript}`;
    const res = await axios.post(
      `https://generativelanguage.googleapis.com/v1/models/${geminiModel}:generateContent?key=${geminiKey}`,
      {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.0 },
      },
      { headers: { "Content-Type": "application/json" }, timeout: 30000 }
    );
    const english = res.data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || transcript;
    return { lang, transcript, english };
  } catch (err: any) {
    logger.warn(`Gemini translate failed, using original transcript: ${err.message}`);
    return { lang, transcript, english: transcript };
  }
}
