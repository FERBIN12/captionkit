"""Fetch N LibriSpeech clips (hf-internal-testing/librispeech_asr_dummy, CC BY 4.0) for the eval.

Audio goes to eval/audio/ (gitignored). References go to eval/audio/refs.json.
Usage: python3 eval/fetch_clips.py [N]
"""
import json, os, sys, urllib.request

N = int(sys.argv[1]) if len(sys.argv) > 1 else 25
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audio")
os.makedirs(OUT, exist_ok=True)
API = ("https://datasets-server.huggingface.co/rows?dataset=hf-internal-testing/librispeech_asr_dummy"
       "&config=clean&split=validation&offset={o}&length={n}")
rows = []
while len(rows) < N:
    with urllib.request.urlopen(API.format(o=len(rows), n=min(100, N - len(rows)))) as r:
        batch = json.load(r)["rows"]
    if not batch:
        break
    rows += batch
refs = []
for item in rows[:N]:
    row = item["row"]
    name = row["id"] + ".flac"
    path = os.path.join(OUT, name)
    if not os.path.exists(path):
        urllib.request.urlretrieve(row["audio"][0]["src"], path)
    refs.append({"id": row["id"], "file": name, "speaker_id": row["speaker_id"], "text": row["text"]})
with open(os.path.join(OUT, "refs.json"), "w") as f:
    json.dump(refs, f, indent=1)
print(f"{len(refs)} clips in {OUT}")
