#!/usr/bin/env python3
"""Offline bounded manifest generation from curated 2024 public AWS metadata + PDF objects.
No network, no private files, no bulk archive. Requires duckdb==1.4.3 and pdftotext/pdfinfo.
Source files are pinned known hashes, and selected pages were reviewed as court's body text
rather than report headnotes. Output manifest may be used for the public preview only.
"""
import argparse, hashlib, json, re, subprocess, pathlib, datetime
import duckdb

REGISTRY="https://registry.opendata.aws/indian-supreme-court-judgments/"
ORIGIN="https://indian-supreme-court-judgments.s3.ap-south-1.amazonaws.com"
ATTR="Pradeep Vanga / Dattam Labs, Indian Supreme Court Judgments, AWS Registry of Open Data (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/); selected text-layer pages and search index derived by Lexora. No endorsement implied."
PARTITION_SHA="07ce1a080d8313ac67fd3374957a7bba044c48c174839eedf3523d9aa2f653ee"
# Exact known official reference links independently matched by neutral citation and institutional parties.
# Source pages are from Digital Supreme Court Reports edition, NOT official API PDF page numbering.
VETTED={
 "2024INSC148":("2024_2_1001_1038","0bbbbd7036bd6f378b2d870e316577feb01a9d5a163088c9a565668083ebca8a",[9,10,11],"Sanjiv Khanna; S.V.N. Bhatti","Civil Appeal No. 7257 of 2011","https://webapi.sci.gov.in/supremecourt/2011/23300/23300_2011_2_1501_50821_Judgement_28-Feb-2024.pdf",["tax deduction at source","telecommunications"],[("Income Tax Act, 1961","194-H")]),
 "2024INSC354":("2024_5_271_284","1ad2ff23498a5b5e84b2187dba4c453044aba8f0d9da3298550a4e0549e959ec",[4,5,6],"Abhay S. Oka; Ujjal Bhuyan","Civil Appeal No. 1121 of 2016","https://webapi.sci.gov.in/supremecourt/2015/34031/34031_2015_7_1502_52765_Judgement_30-Apr-2024.pdf",["central excise","manufacture","labelling"],[("Central Excise Act, 1944","35L(1)(b)"),("Central Excise Tariff Act, 1985","Chapter 18 Note 3")]),
 "2024INSC470":("2024_7_117_126","c096d62e61cafc5eeb4256a686884170b8702c9c4bce182da08d56fd36ec40e3",[4,5,6],"Abhay S. Oka; Pankaj Mithal","Civil Appeal Nos. 143-147 of 2010","https://webapi.sci.gov.in/supremecourt/2009/13984/13984_2009_6_1501_53522_Judgement_08-Jul-2024.pdf",["central excise","valuation","packaging"],[("Central Excise Act, 1944","4A"),("Central Excise Act, 1944","4")]),
 "2024INSC53":("2024_1_642_676","95b3c985515d21384d1f71666f29bb25f4602db33d84613b6cf6dc87a25282bd",[5,6,7],"B. V. Nagarathna; Ujjal Bhuyan","Civil Appeal Nos. 8580-8582 of 2011","https://api.sci.gov.in/supremecourt/2010/25389/25389_2010_7_1501_49749_Judgement_23-Jan-2024.pdf",["income tax","reassessment"],[("Income Tax Act, 1961","147"),("Income Tax Act, 1961","148")]),
 "2024INSC781":("2024_10_860_892","a2efef79ac61ee65e2fa0febf3ee2d1d70b804f75110ed4edea6ba8bbe620ca7",[4,5,6],"Abhay S. Oka; Pankaj Mithal","Civil Appeal Nos. 3291-3294 of 2009","https://api.sci.gov.in/supremecourt/2008/19950/19950_2008_6_1501_56387_Judgement_16-Oct-2024.pdf",["income tax","banking","securities"],[("Income Tax Act, 1961","28")]),
}
def digest(path, max_bytes):
    with path.open("rb") as source:
        data=source.read(max_bytes+1)
    if len(data)>max_bytes: raise SystemExit("Source exceeds review byte limit")
    return hashlib.sha256(data).hexdigest()
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--metadata",type=pathlib.Path,required=True);ap.add_argument("--pdf-directory",type=pathlib.Path,required=True)
    ap.add_argument("--ingestion-output",type=pathlib.Path,help="Optional importer manifest with the same pinned PDF digests")
    ap.add_argument("--output",type=pathlib.Path,required=True);ap.add_argument("--accessed",default="2026-12-22")
    a=ap.parse_args();datetime.date.fromisoformat(a.accessed)
    if digest(a.metadata,4_000_000)!=PARTITION_SHA:raise SystemExit("Metadata partition hash mismatch")
    db=duckdb.connect(":memory:")
    # Partition pruning: one verified local Parquet file, select projected fields only, no raw HTML.
    rows=db.execute("""select title,nc_display,case_id,citation,decision_date,path,court from read_parquet(?) where nc_display in (select unnest(?)) order by nc_display""",[str(a.metadata),list(VETTED)]).fetchall()
    if len(rows)!=len(VETTED): raise SystemExit("Vetted metadata rows missing or duplicated")
    manifest=[]; ingestion=[]
    for title,neutral,case_id,reporter,decision,path,court in rows:
        stem,pdfsha,selected,bench,docket,official,topics,statutes=VETTED[neutral]
        if path!=stem or court!="Supreme Court of India" or case_id.replace(" ","")!=neutral: raise SystemExit("Vetted source identity mismatch")
        pdf=a.pdf_directory/(stem+"_EN.pdf")
        if digest(pdf,8_000_000)!=pdfsha: raise SystemExit("Vetted PDF hash mismatch")
        info=subprocess.check_output(["pdfinfo",str(pdf)],text=True,timeout=20)
        page_count=int(re.search(r"^Pages:\s+(\d+)",info,re.M).group(1))
        first=subprocess.check_output(["pdftotext","-f","1","-l","1","-layout",str(pdf),"-"],text=True,timeout=20)
        if neutral not in re.sub(r"\s+","",first): raise SystemExit("Vetted citation not located")
        pages=[]
        for page in selected:
            # Preserve exact extracted Unicode (including spacing) with only page delimiter removed.
            t=subprocess.check_output(["pdftotext","-f",str(page),"-l",str(page),"-layout","-enc","UTF-8",str(pdf),"-"],text=True,timeout=20).removesuffix("\f")
            if len(t.strip())<=100 or len(t)>=20000 or "Headnotes" in t: raise SystemExit("Vetted excerpt validation failed")
            pages.append({"page":page,"text":t})
        if digest(pdf,8_000_000)!=pdfsha: raise SystemExit("Vetted PDF changed during excerpt extraction")
        ingestion.append(dict(path=stem,year=2024,title=" ".join(title.split()),bench=bench,
          neutralCitation=case_id,reporterCitation=reporter,decisionDate=datetime.datetime.strptime(decision,"%d-%m-%Y").date().isoformat(),expectedSha256=pdfsha))
        manifest.append(dict(collection="dattam_aws_sci",country="IN",jurisdiction="IN-national",court=court,bench=bench,benchStatus="dataset-reported",courtLevel="supreme",year=2024,
          decisionDate=datetime.datetime.strptime(decision,"%d-%m-%Y").date().isoformat(),neutralCitation=case_id,caseId=docket,reporterCitation=reporter,title=title,language="en",topics=topics,statutes=[dict(name=n,section=s) for n,s in statutes],
          sourceUrl=ORIGIN+"/data/pdf/year=2024/english/"+stem+"_EN.pdf",officialUrl=official,datasetUrl=REGISTRY,metadataUrl=ORIGIN+"/metadata/parquet/year=2024/metadata.parquet",license="CC-BY-4.0",attribution=ATTR,sourceEdition="Digital Supreme Court Reports 2024, English text-layer body excerpt",accessedAt=a.accessed,sourceSha256=pdfsha,totalSourcePages=page_count,sourceCoverage="excerpt",pages=pages))
    a.output.write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding="utf-8")
    if a.ingestion_output: a.ingestion_output.write_text(json.dumps(ingestion,ensure_ascii=False,indent=2),encoding="utf-8")
    print(f"Selected {len(manifest)} cases, {sum(len(r['pages']) for r in manifest)} PDF pages, metadata partition count={db.execute('select count(*) from read_parquet(?)',[str(a.metadata)]).fetchone()[0]}")
if __name__=="__main__":main()
