// Runs Whisper in a Web Worker so the page stays responsive. Audio never leaves the browser:
// the only network traffic is downloading the library and model weights (cached afterwards).
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;

let asr = null;
let loadedId = null;

async function load(model, device) {
  if (asr && loadedId === model + device) return;
  asr = await pipeline('automatic-speech-recognition', model, {
    device,
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
    },
  });
  loadedId = model + device;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      const t0 = performance.now();
      await load(data.model, data.device || 'wasm');
      postMessage({ type: 'loaded', ms: performance.now() - t0 });
    } else if (data.type === 'run') {
      const t0 = performance.now();
      let out, wordLevel = true;
      try {
        out = await asr(data.audio, { return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5 });
      } catch (err) {
        // Some exports lack cross-attention outputs; fall back to segment timestamps.
        wordLevel = false;
        out = await asr(data.audio, { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 });
        out.fallbackReason = String(err?.message || err);
      }
      postMessage({ type: 'result', id: data.id, text: out.text, chunks: out.chunks || [], wordLevel, fallbackReason: out.fallbackReason, ms: performance.now() - t0 });
    }
  } catch (err) {
    postMessage({ type: 'error', id: data.id, message: String(err?.message || err) });
  }
};
