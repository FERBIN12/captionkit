# CaptionKit

**Private, in-browser captioning for lecture and teacher videos.** Drop a recording, and Whisper transcribes it inside your browser (nothing is uploaded). CaptionKit then turns the timed words into captions that follow published caption guidelines, shows them live on a video preview, flags every rule a cue breaks, and exports WebVTT and SRT. It can also check caption files you already have, with no AI involved.

Live app: **https://ferbin12.github.io/captionkit/** (laptop browser; Chrome, Edge or Firefox)

![CaptionKit review screen: video preview with live captions, Caption Quality report, editable caption table](docs/img/02-review.png)

## The problem

Deaf and hard-of-hearing students, and students learning in a second language, depend on captions. Many teacher-made lecture videos have none, or only raw auto-captions: long single lines, text that flashes by faster than anyone can read, breaks in the middle of a phrase. Paid captioning services cost money per minute, and cloud auto-captioning means sending recordings of a classroom (student voices, names, questions) to a third party. A teacher who just wants decent captions for Tuesday's lecture has no easy, free, private option.

## What it does

1. **Transcribe locally.** Whisper (tiny.en or base.en) runs in a Web Worker through transformers.js and ONNX Runtime Web, with word-level timestamps. The recording never leaves the computer: the only network traffic is downloading the app, the library, and the model weights once (the browser caches them).
2. **Segment into real captions.** A pure-JS segmenter groups words into cues of at most 2 lines, breaks at sentence ends, commas and pauses instead of mid-phrase, balances the two lines, avoids ending line 1 on words like "the" or "of", and extends timing into silences so each cue stays on screen long enough to read.
3. **Caption Quality report.** Every cue is checked for: empty text, end before start, overlap, too many lines, line too long, too short or too long on screen, reading speed (characters per second), and weak line breaks (advice only). Each problem is shown on its row, in words, not only color.
4. **Edit with a live preview.** Change any time or text; checks and the `<track>` captions on the preview update as you type. "Play from here" jumps to a cue.
5. **Check captions you already have (no AI).** Open an existing `.vtt` or `.srt` to get the same report, attach the video to preview it, and optionally "Reflow to guideline" (keeps the words, rebuilds breaks and timing, with word timing estimated inside each original cue).
6. **Export** WebVTT and SRT.

| Start | Checking an existing .srt |
|---|---|
| ![Start screen](docs/img/01-start.png) | ![Quality report on a messy SRT file](docs/img/03-quality-report.png) |

## Run it

It is a static site with no build step. Any static file server works (ES modules and Web Workers need http, not `file://`):

```sh
git clone https://github.com/FERBIN12/captionkit && cd captionkit
python3 -m http.server 8000      # then open http://localhost:8000
npm test                         # optional: unit tests (Node 20+, no dependencies)
```

## Architecture

```
index.html / styles.css / app.js    UI: file input + drag and drop, table editor, report, <video> + <track>, export
worker.js                           Web Worker: transformers.js 4.3.2 (pinned, jsDelivr) ASR pipeline,
                                    return_timestamps: 'word', 30 s chunks with 5 s stride, device wasm
lib/audio.js                        decode any playable file to mono 16 kHz Float32 (Web Audio API)
lib/segmenter.js                    words -> cues (pure JS): grouping, break scoring, line wrapping, timing
lib/quality.js                      guideline presets + per-cue rule checks (pure JS)
lib/formats.js                      WebVTT / SRT parse and write (pure JS)
lib/wer.js                          word error rate for the eval (pure JS)
eval/                               fetch_clips.py, harness.html, run_eval.py (headless Chromium),
                                    summarize.mjs (re-scores in Node), ui_check.py (end-to-end + screenshots)
test/                               node --test unit tests
```

The AI part is speech recognition. The caption logic around it is deterministic and unit-tested, so the same checks that grade CaptionKit's own output also grade any caption file a teacher brings.

### Guideline sources

| Preset | Lines | Chars per line | Time on screen | Reading speed |
|---|---|---|---|---|
| Standard (default) | 2 | 42 | 5/6 s to 7 s | 20 chars/s |
| DCMP line length | 2 | 32 | 5/6 s to 7 s | 20 chars/s |
| Younger learners | 2 | 32 | 5/6 s to 7 s | 17 chars/s |

The 42 characters per line, 2 lines, 5/6 s minimum (20 frames), 7 s maximum, 20 chars/s (adult) and 17 chars/s (children's programs) values come from the [Netflix Timed Text Style Guide: English (USA)](https://partnerhelp.netflixstudios.com/hc/en-us/articles/217350977-English-USA-Timed-Text-Style-Guide) and its General Requirements. The 32 characters per line comes from the [DCMP Captioning Key](https://dcmp.org/learn/captioningkey). "Do not break a line in the middle of a phrase" (for example after an article or preposition) is advice in both. Mixing the DCMP line length with Netflix timing is our choice, not a rule either source states.

## Evaluation (real runs, raw data in `docs/runs/`)

Setup: 25 clips from [hf-internal-testing/librispeech_asr_dummy](https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy) (LibriSpeech dev-clean, read English audiobook speech, 206.0 s total, 501 reference words), fetched by `eval/fetch_clips.py`. `eval/run_eval.py` serves this repo, opens `eval/harness.html` in headless Chromium (Playwright), and drives the **same `worker.js` and `lib/` code the app uses**. Machine: laptop with an Intel Core i7-12650H, Chromium headless, transformers.js WASM backend, encoder fp32 and decoder 8-bit, no cross-origin isolation headers (same as GitHub Pages). `node eval/summarize.mjs docs/runs/whisper-*.json` re-scores everything in Node from the saved raw Whisper output and confirmed 0 mismatches with the browser's numbers.

WER normalization: lowercase, punctuation removed (apostrophes kept), hyphens split. Numbers and abbreviations are **not** expanded, so "Mr." vs the reference "MISTER" counts as an error. That makes our WER stricter than the usual Whisper normalizer.

### Speech recognition

| Model (download) | Clips | WER, per clip (corpus) | Speed, per clip | Long-form: 25 clips joined (221.0 s) |
|---|---|---|---|---|
| whisper-tiny.en_timestamped (about 64 MB) | 25 | **9.2%** (46 / 501 words) | 50.5 s for 206.0 s of audio, **4.1x real time** | WER 14.2% (29 insertions, see failure case 1), 4.3x real time |
| whisper-base.en_timestamped (about 136 MB) | 25 | **9.6%** (48 / 501 words) | 98.2 s for 206.0 s, **2.1x real time** | WER 7.4% (0 insertions), 2.2x real time |

On these short clips base.en was not more accurate than tiny.en with our strict normalization (most errors for both are "Mr." vs MISTER and names); on the longer joined file base.en was clearly better. 25 clips is a small sample, so treat a 0.4 point difference as noise. Model load times in the logs (3.4 s and 5.5 s) were with weights already in the browser cache, so we do not report them as download times.

### Caption guideline compliance (cues with zero rule errors, same Whisper words for all three methods)

Per-clip results (25 clips), Standard preset:

| Captions built by | tiny.en words | base.en words |
|---|---|---|
| Naive: one cue per 5 s window, one line | 14.0% (7 / 50 cues) | 14.9% (7 / 47) |
| Naive: one cue per 10 words, one line | 20.0% (12 / 60) | 16.7% (10 / 60) |
| **CaptionKit segmenter** | **98.1% (51 / 52)** | **98.1% (51 / 52)** |

All presets, CaptionKit vs the better naive baseline (per clip / long-form 221 s file):

| Preset | tiny.en | base.en |
|---|---|---|
| Standard | 98.1% / 96.2% (baseline 20.0% / 4.4%) | 98.1% / 100% (baseline 16.7% / 2.3%) |
| DCMP line length | 98.4% / 92.4% (baseline 16.7% / 2.2%) | 98.4% / 98.4% (baseline 15.0% / 2.3%) |
| Younger learners (17 cps) | 90.6% / 87.9% (baseline 13.3% / 2.2%) | 88.9% / 92.1% (baseline 10.0% / 2.3%) |

Most naive-baseline failures are lines over the length limit; CaptionKit's remaining failures are listed below. Weak line breaks are counted separately as advice and are not in these rates.

End-to-end app check (`eval/ui_check.py`, real UI in headless Chromium, run locally and against the live GitHub Pages site): keyboard reaches the controls, the 38.7 s sample transcribes with tiny.en (8.8 s locally, 7.3 s on the live site, about 4 to 5x real time; WER 12.2% vs its LibriSpeech reference), all cues appear on the `<track>`, an edit re-runs the checks, both exports contain one entry per cue, an existing .srt is checked and reflowed, and there are no page errors. On the live site the check also logged every network request: only GET requests without a body, to ferbin12.github.io, cdn.jsdelivr.net and the Hugging Face Hub (huggingface.co and its CDN), so the audio stayed in the browser. Results: `docs/runs/ui-check-*.json`.

### Failure cases we found (honest list)

1. **Repeated phrase at a 30 s chunk seam (tiny.en, long audio).** On the 221 s joined file, tiny.en wrote "makes a customary appeal to the last judgment and reminds us that in the Makes the customary appeal..." (the reference has it once). Word timestamps around the seams were squeezed, so a few cues came out at 85 to 460 chars/s (depending on preset). This is where the 29 insertions and the 14.2% long-form WER come from. CaptionKit does not fix it, but the Quality report **flags exactly those cues** ("Reading speed too fast", "On screen too briefly"), which is where a teacher should look. base.en did not show this on the same file.
2. **Names and rare words.** "Quilter" became "Krilter", "Birket" became "Burkett", "like a shampooer in a Turkish bath" became "like Sam Pooer and a Turkish bath"; in the app's sample clip "Brion's" became "Brienne's" and "loincloth" became "tight-laying cloth". Names of students, places and technical terms in a real lecture will fail the same way. Always proofread.
3. **Stretched last word (found and fixed).** In our first run (`docs/runs/v1-before-word-cap-*.json`), Whisper sometimes stretched the last word of a clip to the end of its 30 s window (one 9.2 s clip ended with "factor." lasting 9 s; a 2.2 s clip produced a cue ending at 25 s). We now cap any single word at 1.5 s and clamp cues to the media length; tests cover both.
4. **Short last cues.** A one-word sentence at the very end of the audio ("board.") cannot be held for 5/6 s without running past the media, so it stays flagged.

## Testing

- `npm test` runs **48 unit tests** (node:test, zero dependencies) on the segmenter, quality checks, VTT/SRT parsing and writing, and WER: round trips, CRLF and BOM files, bad timestamps, NOTE blocks, empty input, overlapping and reversed cues, exact rule limits, a word longer than a line, very fast speech, missing and equal timestamps, punctuation tokens, media-length clamping.
- `eval/run_eval.py` and `eval/ui_check.py` exercise the real browser pipeline, as described above.

## Limitations

- English only (the `.en` models). Accuracy drops with accents, noise, overlapping speakers, music, and domain vocabulary; our eval uses clean read speech, so real classrooms will do worse than 9 to 10% WER.
- Whisper can hallucinate or repeat text, especially at chunk seams in long audio (failure case 1).
- No speaker labels and no sound descriptions ([applause], [music]); guidelines for deaf viewers ask for both, so a human still needs to add them.
- Speed depends on the computer. A 1-hour lecture at the measured 2.1x to 4.1x real time takes roughly 15 to 30 minutes on our test laptop, with the tab open. The whole audio track is held in memory.
- Captions are verbatim; CaptionKit flags but never rewrites text that is too fast to read.
- The model download (64 or 136 MB) needs a network connection the first time.

## Credits and licenses

- [transformers.js](https://github.com/huggingface/transformers.js) by Hugging Face, Apache-2.0 (loaded from jsDelivr, version 4.3.2 pinned), which bundles [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT).
- [Whisper](https://github.com/openai/whisper) by OpenAI, MIT. ONNX exports with word timestamps: [onnx-community/whisper-tiny.en_timestamped](https://huggingface.co/onnx-community/whisper-tiny.en_timestamped) and [onnx-community/whisper-base.en_timestamped](https://huggingface.co/onnx-community/whisper-base.en_timestamped), from [openai/whisper-tiny.en](https://huggingface.co/openai/whisper-tiny.en) and [openai/whisper-base.en](https://huggingface.co/openai/whisper-base.en).
- [LibriSpeech](https://www.openslr.org/12) (Panayotov, Chen, Povey, Khudanpur, ICASSP 2015), CC BY 4.0, via [hf-internal-testing/librispeech_asr_dummy](https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy). The app's 38.7 s sample (`samples/librispeech-1272-141231.mp3`) is dev-clean utterances 1272-141231-0001 to 0005, joined and re-encoded; those utterances are not in the eval set.
- Caption guidelines: Netflix Timed Text Style Guide (English, USA), DCMP Captioning Key (links above).
- `samples/messy-example.srt` was written for this project as a deliberately bad example.

## AI disclosure

Built with Claude Code running as Ferbin's hackathon agent: Ferbin set the goal and the ground rules; Claude Code picked the idea, wrote the code, and checked every number by running it.

The runtime AI component is Whisper (pre-existing model, not trained or fine-tuned by us). Pre-existing components are the libraries, model weights, dataset and guidelines credited above. Everything in this repository (app, segmenter, quality checks, parsers, tests, eval harness, docs) was written during the AI OpenBuild event, from Dec 1 2026 onward.

## License

MIT, see [LICENSE](LICENSE).
