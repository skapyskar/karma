#!/usr/bin/env python3
"""Equalize Hey Nova, Sorry and Stop at the most sensitive installed threshold. No network."""
import argparse
import os
import re
import tempfile
from pathlib import Path
import sentencepiece as sp

MODEL = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01"

def replace(path, value):
    if path.is_symlink():
        raise SystemExit(f"Refusing symlinked keyword profile: {path.name}")
    if path.exists() and path.read_text() == value:
        return
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as output:
        output.write(value)
        temp = output.name
    os.replace(temp, path)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    root = parser.parse_args().root.resolve(strict=True)
    model = root / MODEL
    assets = root / "karma-assets-v3" / "nova-kws"
    if (model / "tokens.txt").read_bytes() != (assets / "tokens.txt").read_bytes():
        raise SystemExit("Packaged vocabulary does not match the pinned tokenizer model.")
    vocab = {line.split()[0] for line in (model / "tokens.txt").read_text().splitlines() if line.strip()}
    tokenizer = sp.SentencePieceProcessor(model_file=str(model / "bpe.model"))
    def encode(phrase):
        tokens = tokenizer.encode(phrase, out_type=str)
        if not tokens or any(t not in vocab or t == "<unk>" or any(c.isspace() for c in t) for t in tokens):
            raise SystemExit(f"Unsupported keyword tokens: {phrase}")
        return " ".join(tokens)
    wake = encode("HEY NOVA")
    if wake != "▁HE Y ▁NO V A":
        raise SystemExit("Tokenizer differs from the verified Nova vocabulary.")
    sorry, stop = encode("SORRY"), encode("STOP")
    if len({wake, sorry, stop}) != 3:
        raise SystemExit("Duplicate control keyword sequences.")
    profiles = [assets / f"keywords-nova-{sensitivity}.txt" for sensitivity in ("balanced", "high", "conservative")]
    target = assets / "keywords-interrupt-sorry.txt"
    thresholds = [0.20]
    # Validate every input before replacing any. Other wake phrases remain unchanged.
    for path in profiles:
        if path.is_symlink() or not path.is_file():
            raise SystemExit(f"Invalid existing wake profile: {path.name}")
        match = re.fullmatch(re.escape(wake) + r"(?: #([0-9.]+))? @KARMA_WAKE\n?", path.read_text())
        if not match:
            raise SystemExit(f"Unexpected existing wake profile: {path.name}")
        if match[1] is not None:
            threshold = float(match[1])
            if not 0 < threshold <= 1:
                raise SystemExit(f"Invalid wake threshold: {path.name}")
            thresholds.append(threshold)
    if target.is_symlink() or not target.is_file():
        raise SystemExit("Expected existing interruption profile not found.")
    match = re.fullmatch(re.escape(sorry) + r" #([0-9.]+) @KARMA_INTERRUPT\n" + re.escape(stop) + r" #([0-9.]+) @KARMA_STOP\n?", target.read_text())
    if not match:
        raise SystemExit("Unexpected existing interruption profile; refusing to overwrite it.")
    for value in match.groups():
        threshold = float(value)
        if not 0 < threshold <= 1:
            raise SystemExit("Invalid interruption threshold.")
        thresholds.append(threshold)
    threshold = format(min(thresholds), ".6g")
    for path in profiles:
        replace(path, f"{wake} #{threshold} @KARMA_WAKE\n")
    replace(target, f"{sorry} #{threshold} @KARMA_INTERRUPT\n{stop} #{threshold} @KARMA_STOP\n")
    print(f"Common high-sensitivity threshold: {threshold}")
    print("Verified wake keyword:", profiles[0].read_text().strip())
    print("Verified interruption keywords:", target.read_text().strip())
    print("Only the three Nova profiles and interruption profile changed; other phrases and model files unchanged.")

if __name__ == "__main__":
    main()
