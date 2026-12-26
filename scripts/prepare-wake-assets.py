#!/usr/bin/env python3
"""Prepare local, pinned Sherpa keyword profiles. No network or repository asset writes."""
import argparse
import hashlib
from pathlib import Path
import shutil
import tempfile

import sentencepiece as sp

AAR_SHA = "6420cfb86c2ef8462dadd77b2202b7430487bdfb2bc715e9ce2864871209a80e"
MODEL = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"
MODEL_FILES = [f"{part}-epoch-12-avg-2-chunk-16-left-64.onnx" for part in ("encoder", "decoder", "joiner")] + ["tokens.txt"]
PHRASES = ("kivo", "zuno", "nova", "taviko", "mavelo", "taviro", "paviko", "zavelo", "kavuno", "raviko", "temaro", "naviko", "maviko", "tavuno", "kevano")
THRESHOLDS = {"balanced": "", "high": " #0.18", "conservative": " #0.35"}

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--deps", type=Path, default=Path.home() / "nova-kws-test")
    args = p.parse_args()
    deps = args.deps.resolve()
    if digest(deps / "sherpa-onnx-2.0.2.aar") != AAR_SHA:
        raise SystemExit("Unexpected AAR hash; no assets changed.")
    model = deps / MODEL
    old = deps / "karma-assets/nova-kws"
    for name in MODEL_FILES:
        if digest(model / name) != digest(old / name):
            raise SystemExit(f"Model differs from previously staged prototype: {name}")
    vocab = {line.split()[0] for line in (model / "tokens.txt").read_text().splitlines() if line.strip()}
    tokenizer = sp.SentencePieceProcessor(model_file=str(model / "bpe.model"))
    keywords = {}
    sequences = set()
    for phrase in PHRASES:
        tokens = tokenizer.encode("HEY " + phrase.upper(), out_type=str)
        if not tokens or any(t not in vocab or t == "<unk>" for t in tokens):
            raise SystemExit(f"Unsupported tokenizer output: {phrase}")
        if phrase == "nova" and tokens != ["▁HE", "Y", "▁NO", "V", "A"]:
            raise SystemExit("Tokenizer differs from verified Nova output.")
        if tuple(tokens) in sequences:
            raise SystemExit(f"Duplicate keyword token sequence: {phrase}")
        sequences.add(tuple(tokens))
        print(phrase + ": " + " ".join(tokens))
        for sensitivity, threshold in THRESHOLDS.items():
            keywords[f"keywords-{phrase}-{sensitivity}.txt"] = " ".join(tokens) + threshold + " @KARMA_WAKE\n"
    target = deps / "karma-assets-v3"
    if target.exists():
        staged = target / "nova-kws"
        if not target.is_symlink() and staged.is_dir() and all(digest(staged/n) == digest(model/n) for n in MODEL_FILES) and all((staged/n).read_text() == value for n,value in keywords.items()):
            print("Already prepared; no changes made.")
            return
        raise SystemExit("Existing v3 assets differ; inspect before replacing.")
    tmp = Path(tempfile.mkdtemp(prefix="wake-assets-v3-", dir=deps))
    try:
        staged = tmp / "nova-kws"
        staged.mkdir()
        for name in MODEL_FILES:
            shutil.copy2(model/name, staged/name)
        for name, value in keywords.items():
            (staged/name).write_text(value, encoding="utf-8")
        tmp.rename(target)
    finally:
        if tmp.exists():
            shutil.rmtree(tmp)
    print(f"Prepared {len(keywords)} wake profiles. Existing v2 and prototype assets unchanged.")

if __name__ == "__main__":
    main()
