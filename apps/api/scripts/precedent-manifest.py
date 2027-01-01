#!/usr/bin/env python3
"""Select candidate Supreme Court judgments from public metadata, then enforce
prior review before emitting an ingestible manifest. Requires duckdb==1.4.3.
No PDF download or digest computation; candidate data alone is never trusted.
"""
import argparse, datetime, json, pathlib, re


def reviewed_manifest(candidates, reviewed):
    """Every reviewed entry must match the selected candidate metadata exactly.
    A reviewer supplies a digest from independently verified bytes; do not
    manufacture trust by hashing a freshly downloaded object here.
    """
    if not isinstance(reviewed, list) or not 1 <= len(reviewed) <= 750:
        raise ValueError("Expected 1-750 reviewed entries")
    by_path = {row["path"]: row for row in candidates}
    seen_paths, seen_citations, out = set(), set(), []
    for row in reviewed:
        if not isinstance(row, dict):
            raise ValueError("Invalid reviewed entry")
        digest = row.get("expectedSha256")
        if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Reviewed entry requires a lowercase expected SHA-256")
        metadata = {k: v for k, v in row.items() if k != "expectedSha256"}
        source_path, citation = metadata.get("path"), metadata.get("neutralCitation")
        if not isinstance(source_path, str) or not isinstance(citation, str):
            raise ValueError("Missing reviewed source identity")
        if source_path in seen_paths or citation in seen_citations:
            raise ValueError("Duplicate reviewed source or citation")
        if by_path.get(source_path) != metadata:
            raise ValueError("Reviewed entry does not exactly match candidate metadata")
        seen_paths.add(source_path)
        seen_citations.add(citation)
        out.append(row)
    return out


def main():
    import duckdb
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--metadata-dir", type=pathlib.Path, required=True, help="contains <year>.parquet files")
    ap.add_argument("--years", type=int, nargs="+", required=True)
    ap.add_argument("--per-year", type=int, default=70)
    ap.add_argument("--max-pages", type=int, default=25)
    ap.add_argument("--output", type=pathlib.Path, required=True)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--candidates-only", action="store_true", help="metadata review list; NOT ingestible")
    mode.add_argument("--reviewed", type=pathlib.Path, help="reviewed subset with expectedSha256 for each entry")
    a = ap.parse_args()
    if len(set(a.years)) != len(a.years) or not all(1950 <= year <= 2100 for year in a.years):
        ap.error("Years must be unique and within 1950-2100")
    if not 1 <= a.per_year <= 750 or a.per_year * len(a.years) > 750:
        ap.error("Select at most 750 candidates")
    if not 2 <= a.max_pages <= 100:
        ap.error("Page range must be 2-100")

    db, out, seen = duckdb.connect(), [], set()
    for year in a.years:
        rows = db.execute(
            """select path, title, judge, case_id, citation, decision_date from read_parquet(?)
               where court='Supreme Court of India' and regexp_matches(path, '^[0-9]{4}_[0-9]{1,6}_[0-9]{1,6}_[0-9]{1,6}$')
                 and regexp_matches(case_id, '^[0-9]{4} INSC [0-9]{1,8}$') and coalesce(title,'')<>'' and coalesce(judge,'')<>''
               order by md5(path)""", [str(a.metadata_dir / f"{year}.parquet")]).fetchall()
        taken = 0
        for source_path, title, judge, neutral, reporter, decided in rows:
            first, last = map(int, source_path.split("_")[2:])
            date = datetime.datetime.strptime(decided, "%d-%m-%Y").date()
            # Report volumes can carry earlier decisions; keep identity years consistent.
            if taken >= a.per_year or neutral in seen or date.year != year or not source_path.startswith(f"{year}_") or not neutral.startswith(f"{year} ") or not 2 <= last - first + 1 <= a.max_pages:
                continue
            seen.add(neutral)
            taken += 1
            out.append(dict(path=source_path, year=year, title=" ".join(title.split()), bench=" ".join(judge.split()),
                            neutralCitation=neutral, reporterCitation=reporter, decisionDate=date.isoformat()))
    if a.reviewed:
        if a.reviewed.stat().st_size > 4_000_000:
            ap.error("Reviewed manifest exceeds byte limit")
        out = reviewed_manifest(out, json.loads(a.reviewed.read_text(encoding="utf-8")))
    encoded = json.dumps(out, ensure_ascii=False, indent=1).encode("utf-8")
    if len(encoded) > 4_000_000:
        ap.error("Generated manifest exceeds byte limit")
    a.output.write_bytes(encoded)
    print(f"{len(out)} {'candidates (not ingestible)' if a.candidates_only else 'reviewed judgments'} listed")


if __name__ == "__main__":
    main()
