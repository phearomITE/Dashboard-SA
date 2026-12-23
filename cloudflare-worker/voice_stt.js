// Hybrid Khmer + English Telegram Voice-to-Text (STT) for Written Reasons.
// Primary: Google Gemini 3.5 Flash Lite (when GEMINI_API_KEY secret is set) — best for Khmer + English code-switching & outdoor noise.
// Fallback: Cloudflare Workers AI (@cf/openai/whisper-large-v3-turbo, then @cf/openai/whisper) — built-in $0 free tier, no external API key needed.

const MAX_VOICE_DURATION_SEC = 120;
const MAX_VOICE_BYTES = 4 * 1024 * 1024;
const MAX_TRANSCRIPT_CHARS = 400;

const WHISPER_HALLUCINATION_RE = /^(thank you\.?|thanks for watching\.?|subtitles by.*|bye\.?|you\.?|\.+|\s*)$/i;

export function extractTelegramVoice(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (msg.voice?.file_id) {
    return {
      file_id: msg.voice.file_id,
      duration: Number(msg.voice.duration || 0),
      mime_type: msg.voice.mime_type || "audio/ogg",
      file_size: Number(msg.voice.file_size || 0),
      media_type: "voice",
    };
  }
  if (msg.audio?.file_id) {
    const duration = Number(msg.audio.duration || 0);
    const size = Number(msg.audio.file_size || 0);
    if (duration > MAX_VOICE_DURATION_SEC || (size > 0 && size > MAX_VOICE_BYTES)) return null;
    return {
      file_id: msg.audio.file_id,
      duration,
      mime_type: msg.audio.mime_type || "audio/mpeg",
      file_size: size,
      media_type: "audio",
    };
  }
  return null;
}

function detectMimeType(filePath, fallback = "audio/ogg") {
  const lower = String(filePath || "").toLowerCase();
  if (lower.endsWith(".oga") || lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".webm")) return "audio/webm";
  return fallback || "audio/ogg";
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

function cleanTranscript(raw) {
  let s = String(raw || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^["'«»“”]+|["'«»“”]+$/g, "").trim();
  if (!s || s.length < 2 || WHISPER_HALLUCINATION_RE.test(s)) return "";
  return s.slice(0, MAX_TRANSCRIPT_CHARS);
}

async function downloadTelegramAudio(env, voiceInfo) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token || !voiceInfo?.file_id) return null;
  if (voiceInfo.duration > MAX_VOICE_DURATION_SEC) return null;
  if (voiceInfo.file_size > MAX_VOICE_BYTES) return null;

  const metaResp = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(voiceInfo.file_id)}`
  );
  const meta = await metaResp.json().catch(() => null);
  const filePath = meta?.ok ? meta.result?.file_path : null;
  const fileSize = Number(meta?.result?.file_size || voiceInfo.file_size || 0);
  if (!filePath || (fileSize > 0 && fileSize > MAX_VOICE_BYTES)) return null;

  const audioResp = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
  if (!audioResp.ok) return null;
  const buffer = await audioResp.arrayBuffer();
  if (!buffer || buffer.byteLength === 0 || buffer.byteLength > MAX_VOICE_BYTES) return null;

  return {
    buffer,
    mimeType: detectMimeType(filePath, voiceInfo.mime_type),
  };
}

async function transcribeWithGemini(env, base64Audio, mimeType) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;
  const configured = String(env.GEMINI_STT_MODEL || "").trim();
  const models = configured
    ? [configured]
    : ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite-preview"];

  const prompt =
    "You are a native Cambodian (Khmer) speech-to-text transcriber for a beverage field sales team (Sales Officers reporting to controllers on Telegram). " +
    "Transcribe this voice message accurately into natural Khmer script WITHOUT putting spaces between every Khmer word (keep mixed English sales terms like Morning Talk, Meeting, Dealer, Outlet, Stock, Late, Note, Plan, AL, Day off as spoken). " +
    "Common field terms: បងៗ, ជួយ note, សកម្មភាព, ចុះទីផ្សារ, រៀង late, ព្រឹកមិញ, Morning Talk, ប្រជុំ, ក្រុមការងារ, ផ្លូវឆ្ងាយ, ភ្លៀង, ដេល័រ, រាប់ស្តុក, ឯកសារ, ម៉ូតូខូច, ឈឺ, អរគុណ. " +
    "Output ONLY the clean, faithful transcription on one line with no quotes, labels, or explanations. If there is no intelligible speech, output an empty string.";

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inline_data: { mime_type: mimeType, data: base64Audio } },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.0,
            maxOutputTokens: 256,
          },
        }),
      });
      if (!resp.ok) {
        console.warn(`Gemini STT (${model}) HTTP ${resp.status}`);
        continue;
      }
      const json = await resp.json().catch(() => null);
      const parts = json?.candidates?.[0]?.content?.parts || [];
      const text = cleanTranscript(parts.map((p) => p?.text || "").join(" "));
      if (text) return { text, provider: model };
    } catch (err) {
      console.warn(`Gemini STT (${model}) failed:`, err?.message);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function transcribeWithWorkersAi(env, buffer, base64Audio) {
  if (!env.AI || typeof env.AI.run !== "function") return null;

  try {
    const res = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
      audio: base64Audio,
      task: "transcribe",
      language: "km",
      vad_filter: true,
      initial_prompt: "បង ប្រជុំ ជាមួយ ក្រុមការងារ Morning Talk ផ្លូវឆ្ងាយ ភ្លៀង ដេល័រ Dealer Outlet Late Visit",
    });
    const text = cleanTranscript(res?.text || "");
    if (text) return { text, provider: "workers-ai-whisper-v3-turbo" };
  } catch (err) {
    console.warn("Workers AI whisper-large-v3-turbo failed:", err?.message);
  }

  try {
    const res = await env.AI.run("@cf/openai/whisper", {
      audio: [...new Uint8Array(buffer)],
    });
    const text = cleanTranscript(res?.text || "");
    if (text) return { text, provider: "workers-ai-whisper" };
  } catch (err) {
    console.warn("Workers AI whisper fallback failed:", err?.message);
  }

  return null;
}

export async function transcribeTelegramVoice(env, voiceInfo) {
  if (!voiceInfo?.file_id) return null;
  const downloaded = await downloadTelegramAudio(env, voiceInfo).catch((err) => {
    console.warn("Telegram voice download failed:", err?.message);
    return null;
  });
  if (!downloaded) return null;

  const base64Audio = arrayBufferToBase64(downloaded.buffer);

  // 1. Primary: Gemini 2.5 Flash (best Khmer + English code-switching accuracy)
  const geminiResult = await transcribeWithGemini(env, base64Audio, downloaded.mimeType);
  if (geminiResult?.text) {
    return { ...geminiResult, duration: voiceInfo.duration || 0 };
  }

  // 2. Fallback: Cloudflare Workers AI (built-in free tier, zero external keys)
  const cfResult = await transcribeWithWorkersAi(env, downloaded.buffer, base64Audio);
  if (cfResult?.text) {
    return { ...cfResult, duration: voiceInfo.duration || 0 };
  }

  return null;
}
