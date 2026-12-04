"""Convert an ECDICT CSV obtained from upstream into kzABooks local shards."""
import argparse
import csv
import json
import os
from pathlib import Path


def letter(word):
    return word[0] if word and 'a' <= word[0] <= 'z' else '_'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--profile", type=Path,
                        default=Path(os.environ.get("APPDATA", Path.home() / ".config")) / "kzABooks")
    args = parser.parse_args()
    shards = {ch: {"words": {}, "forms": {}} for ch in "_abcdefghijklmnopqrstuvwxyz"}
    count = 0
    with args.csv.open(encoding="utf-8-sig", newline="") as source:
        rows = csv.DictReader(source)
        required = {"word", "phonetic", "translation", "definition", "pos", "exchange"}
        if not required.issubset(rows.fieldnames or []):
            parser.error("Not an ECDICT CSV: required columns are missing")
        for row in rows:
            word = (row["word"] or "").strip().lower()
            if not word or len(word) > 60 or word in ("__proto__", "constructor", "prototype"):
                continue
            shard = shards[letter(word)]
            if word in shard["words"]:
                continue
            fields = [(row[key] or "").replace("\\n", "\n") for key in
                      ("phonetic", "translation", "definition", "pos", "exchange")]
            if not (fields[1] or fields[2]):
                continue
            shard["words"][word] = fields
            count += 1
            for entry in fields[4].split("/"):
                kind, _, form = entry.partition(":")
                form = form.strip().lower()
                if kind in ("p", "d", "i", "3", "r", "t", "s") and form and form != word:
                    if form not in ("__proto__", "constructor", "prototype"):
                        shards[letter(form)]["forms"].setdefault(form, word)
    if not count:
        parser.error("No usable dictionary entries were found")
    dest = args.profile / "dict"
    dest.mkdir(parents=True, exist_ok=True)
    for ch, shard in shards.items():
        temp = dest / (ch + ".json.tmp")
        temp.write_text(json.dumps(shard, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        temp.replace(dest / (ch + ".json"))
    print(f"Imported {count:,} entries into {dest}. Restart kzABooks.")


if __name__ == "__main__":
    main()

