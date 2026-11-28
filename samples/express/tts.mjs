// Text to speech with ElevenLabs, behind POST /api/tts.
//
// The stylist page asks for audio here and hands it to presenter.presentWithAudio(),
// which plays it on the avatar instead of Perxona's own voice (the gestures and the
// face still come from Perxona). The ElevenLabs key stays on this server: the
// browser only ever receives the audio.
//
// Off until both ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID are set; the route
// answers 501 and the page keeps using Perxona's voice.

const API = "https://api.elevenlabs.io/v1";
const DEFAULT_MODEL = "eleven_flash_v2_5"; // ElevenLabs' fast model
const MAX_CHARS = 1000; // a stylist reply is a few sentences; this route spends credits
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;

export const ttsConfigured = (env = process.env) =>
  Boolean(env.ELEVENLABS_API_KEY && env.ELEVENLABS_VOICE_ID);

const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > RATE_MAX;
}

/**
 * Express handler for POST /api/tts.
 * Request: { text: string } · Returns: audio/mpeg
 * Errors:  400 bad text · 429 too many requests · 501 not configured · 502 ElevenLabs failed
 */
export function createTtsHandler({ env = process.env, fetchImpl = fetch } = {}) {
  return async (req, res) => {
    if (!ttsConfigured(env)) {
      res.status(501).json({
        error: "ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID are not configured.",
      });
      return;
    }
    const text = req.body?.text;
    if (typeof text !== "string" || !text.trim() || text.length > MAX_CHARS) {
      res.status(400).json({ error: `'text' must be 1 to ${MAX_CHARS} characters.` });
      return;
    }
    if (rateLimited(req.ip ?? "unknown")) {
      res.status(429).json({ error: "Too many requests. Try again in a minute." });
      return;
    }

    const voice = encodeURIComponent(env.ELEVENLABS_VOICE_ID);
    const model = env.ELEVENLABS_MODEL ?? DEFAULT_MODEL;
    let upstream;
    try {
      upstream = await fetchImpl(`${API}/text-to-speech/${voice}?output_format=mp3_44100_128`, {
        method: "POST",
        headers: {
          "xi-api-key": env.ELEVENLABS_API_KEY,
          "content-type": "application/json",
          accept: "audio/mpeg",
        },
        body: JSON.stringify({ text, model_id: model }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      console.error("POST /api/tts → ElevenLabs unreachable");
      res.status(502).json({ error: "Text to speech is unreachable." });
      return;
    }
    if (!upstream.ok) {
      // The reason goes to the server log; the browser only gets the status.
      console.error(
        `POST /api/tts → ElevenLabs ${upstream.status} (${model}): ${(await upstream.text()).slice(0, 300)}`,
      );
      res.status(502).json({ error: `Text to speech answered ${upstream.status}.` });
      return;
    }
    res
      .set({ "content-type": "audio/mpeg", "cache-control": "no-store" })
      .send(Buffer.from(await upstream.arrayBuffer()));
  };
}
