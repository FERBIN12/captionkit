"""Run the real in-browser CaptionKit pipeline headless and save raw results.

Serves the repo over http://127.0.0.1, opens eval/harness.html in headless Chromium,
and drives the same worker.js + lib/ modules the app uses. Writes docs/runs/<model>-<date>.json.

Usage: python3 eval/run_eval.py MODEL_ID [N_CLIPS] [--probe]
"""
import datetime, functools, http.server, json, os, platform, socketserver, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
args = [a for a in sys.argv[1:] if not a.startswith("--")]
MODEL = args[0] if args else "onnx-community/whisper-tiny.en"
N = int(args[1]) if len(args) > 1 else 25
PROBE = "--probe" in sys.argv
refs = json.load(open(os.path.join(ROOT, "eval/audio/refs.json")))[:N]

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

httpd = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
port = httpd.server_address[1]
threading.Thread(target=httpd.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{port}"

SCORE_JS = """async ([chunks, ref, hyp, wordLevel, mediaDuration]) => {
  const seg = await import('/lib/segmenter.js');
  const q = await import('/lib/quality.js');
  const w = await import('/lib/wer.js');
  const words = wordLevel ? chunks.map(c => ({ text: c.text, start: c.timestamp[0], end: c.timestamp[1] })) : seg.chunksToWords(chunks);
  const out = { wer: w.wordErrors(ref, hyp), methods: {} };
  const methods = {
    captionkit: (p) => seg.segment(words, { ...p, mediaDuration }),
    fixed5s: () => seg.fixedWindowCues(words, 5, { mediaDuration }),
    fixed10words: () => seg.fixedWordCues(words, 10, { mediaDuration }),
  };
  for (const [pname, preset] of Object.entries(q.PRESETS)) {
    out.methods[pname] = {};
    for (const [m, fn] of Object.entries(methods)) {
      const cues = fn(preset);
      const r = q.checkCues(cues, preset);
      out.methods[pname][m] = { ...r.summary, cues: pname === 'standard' ? cues : undefined };
    }
  }
  return out;
}"""

profile = os.path.expanduser("~/.cache/captionkit-eval-profile")
env = dict(os.environ, DISPLAY=":99")
with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(profile, headless=True, args=["--mute-audio"], env=env)
    page = ctx.new_page()
    logs = []
    page.on("console", lambda m: logs.append(m.text))
    page.goto(base + "/eval/harness.html")
    page.wait_for_function("document.getElementById('status').textContent === 'ready'")
    t0 = time.time()
    loaded = page.evaluate("([m]) => ck.load(m)", [MODEL])
    load_s = time.time() - t0
    print("load", loaded.get("type"), round(load_s, 1), "s", loaded.get("message", ""))
    if loaded.get("type") != "loaded":
        print("\n".join(logs[-20:])); sys.exit(1)
    clips = []
    for i, r in enumerate(refs):
        res = page.evaluate("([u]) => ck.transcribeUrl(u)", [f"/eval/audio/{r['file']}"])
        if res.get("type") != "result":
            print("ERROR", r["id"], res); clips.append({"id": r["id"], "error": res.get("message")}); continue
        score = page.evaluate(SCORE_JS, [res["chunks"], r["text"], res["text"], res["wordLevel"], res["audioSec"]])
        clip = {"id": r["id"], "speaker_id": r["speaker_id"], "audio_sec": res["audioSec"], "asr_ms": res["ms"],
                "rtf": res["ms"] / 1000 / res["audioSec"], "word_level": res["wordLevel"],
                "fallback_reason": res.get("fallbackReason"), "reference": r["text"], "hypothesis": res["text"],
                "chunks": res["chunks"], **score}
        clips.append(clip)
        print(f"{i+1:2d} {r['id']} {res['audioSec']:5.1f}s rtf={clip['rtf']:.3f} wer={score['wer']['wer']:.3f} word={res['wordLevel']}")
        if PROBE:
            print(json.dumps(res["chunks"][:8])); break
    longform = None
    if not PROBE:
        urls = [f"/eval/audio/{r['file']}" for r in refs]
        res = page.evaluate("([u]) => ck.transcribeConcat(u)", [urls])
        ref = " ".join(r["text"] for r in refs)
        score = page.evaluate(SCORE_JS, [res["chunks"], ref, res["text"], res["wordLevel"], res["audioSec"]])
        longform = {"clips": len(urls), "gap_sec": 0.6, "audio_sec": res["audioSec"], "asr_ms": res["ms"],
                    "rtf": res["ms"] / 1000 / res["audioSec"], "word_level": res["wordLevel"],
                    "offsets": res["offsets"], "reference": ref, "hypothesis": res["text"], "chunks": res["chunks"], **score}
        print(f"longform {res['audioSec']:.1f}s rtf={longform['rtf']:.3f} wer={score['wer']['wer']:.3f}")
    browser_version = ctx.browser.version if ctx.browser else None
    ctx.close()
httpd.shutdown()

ok = [c for c in clips if "error" not in c]
def agg(key):
    out = {}
    for preset in ok[0]["methods"]:
        out[preset] = {}
        for m in ok[0]["methods"][preset]:
            tot = sum(c["methods"][preset][m]["total"] for c in ok)
            comp = sum(c["methods"][preset][m]["compliant"] for c in ok)
            out[preset][m] = {"cues": tot, "compliant": comp, "rate": comp / tot if tot else None,
                              "by_rule": {k: sum(c["methods"][preset][m]["byRule"][k] for c in ok) for k in ok[0]["methods"][preset][m]["byRule"]}}
    return out
errs = sum(c["wer"]["errors"] for c in ok); refw = sum(c["wer"]["refWords"] for c in ok)
audio = sum(c["audio_sec"] for c in ok); asr = sum(c["asr_ms"] for c in ok) / 1000
summary = {"model": MODEL, "clips": len(ok), "failed_clips": len(clips) - len(ok), "audio_sec": audio,
           "corpus_wer": errs / refw if refw else None, "ref_words": refw, "word_errors": errs,
           "asr_sec": asr, "rtf": asr / audio if audio else None, "model_load_sec_incl_download_or_cache": load_s,
           "compliance": agg("methods") if ok else None}
cpu = subprocess.run(["sh", "-c", "lscpu | grep 'Model name' | sed 's/.*: *//'"], capture_output=True, text=True).stdout.strip()
out = {"run_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
       "env": {"cpu": cpu, "os": platform.platform(), "browser": "Chromium " + str(browser_version) + " headless (Playwright)",
               "backend": "transformers.js 4.3.2, device wasm, encoder fp32 / decoder q8",
               "dataset": "hf-internal-testing/librispeech_asr_dummy clean/validation (LibriSpeech dev-clean, CC BY 4.0)"},
       "summary": summary, "longform": longform, "clips": clips}
os.makedirs(os.path.join(ROOT, "docs/runs"), exist_ok=True)
name = MODEL.split("/")[-1] + ("-probe" if PROBE else "") + "-" + datetime.date.today().isoformat() + ".json"
json.dump(out, open(os.path.join(ROOT, "docs/runs", name), "w"), indent=1)
print(json.dumps(summary, indent=1)[:3000])
print("saved docs/runs/" + name)
