import { test } from "node:test";
import assert from "node:assert/strict";

test("voice too short gate: <4000 bytes throws VoiceTooQuietError", async () => {
  const { transcribeVoiceOpenRouter } = await import("../src/services/stt.service");
  const tiny = Buffer.alloc(3000, 0);
  try {
    await transcribeVoiceOpenRouter(tiny, "audio/webm");
    assert.fail("should have thrown VoiceTooQuietError");
  } catch (e: any) {
    assert.equal(e.name, "VoiceTooQuietError");
    assert.match(e.message.toLowerCase(), /too short|too quiet/);
  }
});

test("hallucinated single word 'and' detected as too quiet after transcription", async () => {
  // Mock axios to return hallucinated transcript
  const axios = await import("axios");
  const origPost = axios.default.post;
  (axios.default as any).post = async (url: string) => {
    if (url.includes("/audio/transcriptions")) {
      return { data: { text: "and", language: "en" } };
    }
    throw new Error("unexpected url " + url);
  };
  const { transcribeVoiceOpenRouter } = await import("../src/services/stt.service");
  // Need >4000 bytes to pass early gate, so create 5000 byte buffer
  const buf = Buffer.alloc(5000, 1);
  try {
    await transcribeVoiceOpenRouter(buf, "audio/webm");
    assert.fail("should have thrown VoiceTooQuietError for hallucination");
  } catch (e: any) {
    assert.equal(e.name, "VoiceTooQuietError");
    assert.match(e.message, /too quiet|unclear/);
  } finally {
    (axios.default as any).post = origPost;
  }
});

test("valid transcript not flagged as hallucination", async () => {
  const axios = await import("axios");
  const origPost = axios.default.post;
  (axios.default as any).post = async (url: string) => {
    if (url.includes("/audio/transcriptions")) {
      return { data: { text: "I want 7 black pens", language: "en" } };
    }
    throw new Error("unexpected");
  };
  const { transcribeVoiceOpenRouter } = await import("../src/services/stt.service");
  const buf = Buffer.alloc(5000, 1);
  try {
    const res = await transcribeVoiceOpenRouter(buf, "audio/webm");
    assert.equal(res.english, "I want 7 black pens");
  } finally {
    (axios.default as any).post = origPost;
  }
});

test("preprocess fallback: without ffmpeg still proceeds", async () => {
  // Ensure that even if ffmpeg not installed, transcription proceeds with raw buffer
  const axios = await import("axios");
  const origPost = axios.default.post;
  (axios.default as any).post = async (url: string) => {
    if (url.includes("/audio/transcriptions")) {
      return { data: { text: "Need 5 ream paper", language: "en" } };
    }
    throw new Error("unexpected");
  };
  const { transcribeVoiceOpenRouter } = await import("../src/services/stt.service");
  const buf = Buffer.alloc(8000, 1);
  try {
    const res = await transcribeVoiceOpenRouter(buf, "audio/webm");
    assert.ok(res.transcript.length > 0);
  } finally {
    (axios.default as any).post = origPost;
  }
});
