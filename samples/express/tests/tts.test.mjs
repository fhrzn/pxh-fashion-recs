// POST /api/tts with ElevenLabs faked: what it asks for, what it refuses, and
// that the key never reaches the browser.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTtsHandler, ttsConfigured } from "../tts.mjs";

const env = { ELEVENLABS_API_KEY: "sk_secret", ELEVENLABS_VOICE_ID: "voice 1" };

/** Minimal express response: records the status, headers and body. */
const fakeRes = () => {
  const res = { status: 200, headers: {}, body: undefined };
  res.status = (code) => ((res.code = code), res);
  res.set = (headers) => ((res.headers = headers), res);
  res.json = (body) => ((res.body = body), res);
  res.send = (body) => ((res.body = body), res);
  return res;
};

const run = async (handler, body, ip = "1.1.1.1") => {
  const res = fakeRes();
  await handler({ body, ip }, res);
  return res;
};

const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
const upstream = (status = 200, payload = audio) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(payload, { status });
  };
  return { calls, fetchImpl };
};

describe("ttsConfigured", () => {
  it("needs both the key and the voice", () => {
    assert.equal(ttsConfigured(env), true);
    assert.equal(ttsConfigured({ ELEVENLABS_API_KEY: "k" }), false);
    assert.equal(ttsConfigured({}), false);
  });
});

describe("POST /api/tts", () => {
  it("answers 501 when ElevenLabs is not configured", async () => {
    const res = await run(createTtsHandler({ env: {} }), { text: "Hi." });
    assert.equal(res.code, 501);
  });

  it("returns the MP3 from ElevenLabs for the configured voice", async () => {
    const { calls, fetchImpl } = upstream();

    const res = await run(createTtsHandler({ env, fetchImpl }), { text: "Hello there." });

    assert.equal(res.headers["content-type"], "audio/mpeg");
    assert.deepEqual([...res.body], [...audio]);
    assert.match(calls[0].url, /\/v1\/text-to-speech\/voice%201\?output_format=mp3_/);
    assert.equal(calls[0].init.headers["xi-api-key"], "sk_secret");
    assert.deepEqual(calls[0].body, { text: "Hello there.", model_id: "eleven_flash_v2_5" });
  });

  it("uses ELEVENLABS_MODEL when set", async () => {
    const { calls, fetchImpl } = upstream();
    await run(createTtsHandler({ env: { ...env, ELEVENLABS_MODEL: "eleven_v3" }, fetchImpl }), { text: "Hi." });
    assert.equal(calls[0].body.model_id, "eleven_v3");
  });

  it("refuses missing, blank and oversized text without calling ElevenLabs", async () => {
    const { calls, fetchImpl } = upstream();
    const handler = createTtsHandler({ env, fetchImpl });
    for (const text of [undefined, "  ", 5, "x".repeat(1001)])
      assert.equal((await run(handler, { text })).code, 400);
    assert.equal(calls.length, 0);
  });

  it("answers 502 with the status only, never the provider's reason or the key", async () => {
    const { fetchImpl } = upstream(401, "invalid api key sk_secret");
    const res = await run(createTtsHandler({ env, fetchImpl }), { text: "Hi." });
    assert.equal(res.code, 502);
    assert.doesNotMatch(JSON.stringify(res.body), /sk_secret|invalid/);
    assert.match(res.body.error, /401/);
  });

  it("answers 502 when ElevenLabs is unreachable", async () => {
    const fetchImpl = async () => {
      throw new Error("ECONNREFUSED");
    };
    const res = await run(createTtsHandler({ env, fetchImpl }), { text: "Hi." });
    assert.equal(res.code, 502);
  });

  it("limits how often one address can ask", async () => {
    const { fetchImpl } = upstream();
    const handler = createTtsHandler({ env, fetchImpl });
    const codes = [];
    for (let i = 0; i < 31; i++) codes.push((await run(handler, { text: "Hi." }, "9.9.9.9")).code);
    assert.equal(codes.at(-1), 429);
    assert.equal(codes.filter((c) => c === 429).length, 1);
  });
});
