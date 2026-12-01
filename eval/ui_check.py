"""Headless end-to-end check of the real app (local or the live GitHub Pages URL).

Opens index.html, runs the sample clip through Whisper, checks captions appear on the <track>,
edits a cue, exports VTT and SRT, loads samples/messy-example.srt into the Quality report, and
takes screenshots to docs/img/. Writes docs/runs/ui-check-<label>-<date>.json.

Usage: python3 eval/ui_check.py [BASE_URL] [--shots]
       (no BASE_URL = serve this repo locally)
"""
import datetime, functools, http.server, json, os, socketserver, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
args = [a for a in sys.argv[1:] if not a.startswith("--")]
SHOTS = "--shots" in sys.argv
if args:
    base, label = args[0].rstrip("/") + "/", "live"
else:
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    httpd = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base, label = f"http://127.0.0.1:{httpd.server_address[1]}/", "local"

img = lambda n: os.path.join(ROOT, "docs/img", n)
checks = {}
def check(name, ok, detail=""):
    checks[name] = {"ok": bool(ok), "detail": detail}
    print(("PASS " if ok else "FAIL ") + name, detail)

profile = os.path.expanduser("~/.cache/captionkit-eval-profile")
with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(profile, headless=True, args=["--mute-audio", "--autoplay-policy=no-user-gesture-required"],
                                               env=dict(os.environ, DISPLAY=":99"), viewport={"width": 1440, "height": 900},
                                               device_scale_factor=1, accept_downloads=True)
    page = ctx.new_page()
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    ctx.on("request", lambda r: requests.append((r.method, r.url.split("/")[2] if "://" in r.url else r.url[:20], r.post_data is not None)))
    page.goto(base, wait_until="networkidle")
    check("page loads", page.title().startswith("CaptionKit"), page.title())
    if SHOTS:
        page.screenshot(path=img("01-start.png"))
    # keyboard: the sample button must be reachable with Tab
    tabbed = []
    for _ in range(8):
        page.keyboard.press("Tab")
        tabbed.append(page.evaluate("document.activeElement.id || document.activeElement.textContent.trim().slice(0,30)"))
    check("keyboard reaches sample button", "sample-btn" in tabbed, str(tabbed))
    t0 = time.time()
    page.focus("#sample-btn"); page.keyboard.press("Enter")
    page.wait_for_function("window.captionkit.status && (window.captionkit.status.startsWith('Done') || window.captionkit.status.startsWith('Could not'))", timeout=600000)
    st = page.evaluate("window.captionkit.status")
    run = page.evaluate("window.captionkit.lastRun")
    check("sample transcribed in browser", st.startswith("Done"), st)
    ncues = page.evaluate("window.captionkit.cues.length")
    check("cues produced", ncues > 0, f"{ncues} cues, word timestamps={run and run.get('wordLevel')}")
    ref = open(os.path.join(ROOT, "samples/librispeech-1272-141231.reference.txt")).read()
    wer = page.evaluate("async ([r, h]) => (await import('./lib/wer.js')).wordErrors(r, h)", [ref, run["text"] if run else ""])
    track = page.evaluate("""() => new Promise(res => { const v = document.querySelector('video'); v.currentTime = 4;
        setTimeout(() => { const t = v.textTracks[0]; res({ mode: t && t.mode, cues: t && t.cues ? t.cues.length : 0,
        active: t && t.activeCues && t.activeCues[0] ? t.activeCues[0].text : null }); }, 1500); })""")
    check("captions on the <track>", track["cues"] == ncues and track["mode"] == "showing", json.dumps(track))
    if SHOTS:
        page.evaluate("document.querySelector('#work').scrollIntoView()")
        page.wait_for_timeout(500)
        page.screenshot(path=img("02-review.png"))
    # edit: make cue 1 far too long, quality must flag it, then restore
    first = page.locator("#cue-table tbody tr").first.locator("textarea")
    orig = first.input_value()
    first.fill(orig.replace("\n", " ") + " and this extra sentence makes the cue far too long to read in time.")
    flagged = page.evaluate("window.captionkit.report.perCue[0].issues.map(i => i.rule)")
    check("editing a cue re-runs quality checks", "lineLength" in flagged or "lines" in flagged, str(flagged))
    first.fill(orig)
    with page.expect_download() as d:
        page.click("#export-vtt")
    vtt_path = os.path.join("/tmp", "ck-export.vtt"); d.value.save_as(vtt_path)
    vtt = open(vtt_path).read()
    with page.expect_download() as d2:
        page.click("#export-srt")
    srt_path = os.path.join("/tmp", "ck-export.srt"); d2.value.save_as(srt_path)
    srt = open(srt_path).read()
    check("WebVTT export", vtt.startswith("WEBVTT") and vtt.count("-->") == ncues, d.value.suggested_filename)
    check("SRT export", srt.startswith("1\n") and srt.count("-->") == ncues, d2.value.suggested_filename)
    # non-AI path: check an existing caption file
    page.set_input_files("#caption-file", os.path.join(ROOT, "samples/messy-example.srt"))
    page.wait_for_function("window.captionkit.status.startsWith('Checked')")
    summ = page.evaluate("window.captionkit.report.summary")
    check("existing .srt checked", summ["total"] == 4 and summ["compliant"] < 4, json.dumps(summ))
    page.click("#resegment")
    summ2 = page.evaluate("window.captionkit.report.summary")
    check("reflow improves imported captions", summ2["complianceRate"] > summ["complianceRate"],
          f'{summ["compliant"]}/{summ["total"]} -> {summ2["compliant"]}/{summ2["total"]}')
    page.set_input_files("#caption-file", os.path.join(ROOT, "samples/messy-example.srt"))
    page.wait_for_function("window.captionkit.report.summary.total === 4")
    if SHOTS:
        page.set_input_files("#preview-file", os.path.join(ROOT, "samples/librispeech-1272-141231.mp3"))
        page.evaluate("document.querySelector('#work').scrollIntoView()")
        page.wait_for_timeout(500)
        page.screenshot(path=img("03-quality-report.png"))
    check("no page errors", not errors, "; ".join(errors[:3]))
    hosts = sorted({h for _, h, _ in requests})
    sent = [r for r in requests if r[0] != "GET" or r[2]]
    check("no request carries a body (audio stays local)", not sent, f"hosts contacted: {hosts}; non-GET or body: {sent[:3]}")
    ctx.close()

out = {"run_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"), "base_url": base if label == "live" else "local http server",
       "sample": {"audio_sec": run and run["seconds"], "asr_ms": run and run["ms"], "model": run and run["model"],
                  "wall_sec_incl_model_load_and_ui": round(time.time() - t0, 1), "wer_vs_librispeech_reference": wer, "transcript": run and run["text"]},
       "checks": checks, "all_passed": all(c["ok"] for c in checks.values())}
name = f"ui-check-{label}-{datetime.date.today().isoformat()}.json"
json.dump(out, open(os.path.join(ROOT, "docs/runs", name), "w"), indent=1)
print("saved docs/runs/" + name, "ALL PASSED" if out["all_passed"] else "SOME FAILED")
