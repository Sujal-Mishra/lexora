#!/usr/bin/env python3
"""List Supreme Court judgments to index, from the public AWS dataset's yearly metadata files.

Selection is a repeatable sample (ordered by a hash of the file name), not a relevance
judgement. Requires duckdb==1.4.3. Metadata only: no PDFs are read here.
"""
import argparse, datetime, json, pathlib
import duckdb

ap = argparse.ArgumentParser(description=__doc__)
ap.add_argument("--metadata-dir", type=pathlib.Path, required=True, help="contains <year>.parquet files")
ap.add_argument("--years", type=int, nargs="+", required=True)
ap.add_argument("--per-year", type=int, default=70)
ap.add_argument("--max-pages", type=int, default=25)
ap.add_argument("--output", type=pathlib.Path, required=True)
a = ap.parse_args()

db, out, seen = duckdb.connect(), [], set()
for year in a.years:
    rows = db.execute(
        """select path, title, judge, case_id, citation, decision_date from read_parquet(?)
           where court='Supreme Court of India' and regexp_matches(path, '^[0-9]{4}_[0-9]+_[0-9]+_[0-9]+$')
             and regexp_matches(case_id, '^[0-9]{4} INSC [0-9]+$') and coalesce(title,'')<>'' and coalesce(judge,'')<>''
           order by md5(path)""", [str(a.metadata_dir / f"{year}.parquet")]).fetchall()
    taken = 0
    for path, title, judge, neutral, reporter, decided in rows:
        first, last = map(int, path.split("_")[2:])
        date = datetime.datetime.strptime(decided, "%d-%m-%Y").date()
        # Report volumes can carry the previous year's decisions; the store requires matching years.
        if taken >= a.per_year or neutral in seen or date.year != year or not 2 <= last - first + 1 <= a.max_pages:
            continue
        seen.add(neutral); taken += 1
        out.append(dict(path=path, year=year, title=" ".join(title.split()), bench=" ".join(judge.split()),
                        neutralCitation=neutral, reporterCitation=reporter, decisionDate=date.isoformat()))
a.output.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"{len(out)} judgments listed")
