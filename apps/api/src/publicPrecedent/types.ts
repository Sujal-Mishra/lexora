import { z } from "zod";
const key=z.string().trim().min(1).max(300);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{const d=new Date(s+"T00:00:00Z");return !Number.isNaN(+d)&&d.toISOString().slice(0,10)===s;});
export const DATTAM_DATASET="https://registry.opendata.aws/indian-supreme-court-judgments/";
export const DATTAM_ORIGIN="https://indian-supreme-court-judgments.s3.ap-south-1.amazonaws.com";
export const DATTAM_ATTRIBUTION="Pradeep Vanga / Dattam Labs, Indian Supreme Court Judgments, AWS Registry of Open Data (CC BY 4.0); Lexora extracts selected text-layer pages and derives search indexes.";
export const sourceInput=z.object({
  collection:z.enum(["dattam_aws_sci","synthetic"]),country:z.enum(["IN","GB","US"]),jurisdiction:key,court:key,bench:key,
  benchStatus:z.enum(["dataset-reported","unverified","synthetic"]),courtLevel:z.enum(["supreme","high","appellate","trial","other"]),
  year:z.number().int().min(1900).max(2100),decisionDate:date,neutralCitation:key,caseId:key,reporterCitation:key.nullable(),
  title:key,language:z.enum(["en","hi"]),topics:z.array(key).max(20),statutes:z.array(z.object({name:key,section:key}).strict()).max(50),
  sourceUrl:z.string().url().max(1000),officialUrl:z.string().url().max(1000).nullable(),datasetUrl:z.string().url().max(1000),metadataUrl:z.string().url().max(1000),
  license:z.literal("CC-BY-4.0"),attribution:z.string().min(20).max(2000),sourceEdition:key,accessedAt:date,sourceSha256:hash,totalSourcePages:z.number().int().min(1).max(10000),
  sourceCoverage:z.enum(["excerpt","full-text-layer"]),
  pages:z.array(z.object({page:z.number().int().positive(),text:z.string().min(1).max(20000)}).strict()).min(1).max(100),
}).strict().superRefine((x,ctx)=>{
  const reject=(message:string)=>ctx.addIssue({code:"custom",message});
  if(x.decisionDate.slice(0,4)!==String(x.year))reject("Decision year mismatch");
  if(x.pages.some((p,i)=>p.page>x.totalSourcePages||(i>0&&p.page<=x.pages[i-1].page)))reject("Invalid ordered PDF pages");
  if(x.sourceCoverage==="full-text-layer"&&(x.pages.length!==x.totalSourcePages||x.pages.some((p,i)=>p.page!==i+1)))reject("Full coverage not established");
  if(x.collection==="dattam_aws_sci"){
    const sourcePattern=new RegExp("^"+DATTAM_ORIGIN.replaceAll(".","\\.")+"/data/pdf/year="+x.year+"/english/\\d{4}_\\d+_\\d+_\\d+_EN\\.pdf$");
    if(x.country!=="IN"||x.jurisdiction!=="IN-national"||x.court!=="Supreme Court of India"||x.courtLevel!=="supreme"||x.language!=="en"||x.benchStatus==="synthetic"||
      x.datasetUrl!==DATTAM_DATASET||x.metadataUrl!==DATTAM_ORIGIN+"/metadata/parquet/year="+x.year+"/metadata.parquet"||!sourcePattern.test(x.sourceUrl)||!/^\d{4}\s+INSC\s+\d+$/i.test(x.neutralCitation)||!x.attribution.includes("Dattam Labs"))reject("Unverified source scope");
    if(x.officialUrl&&!/^https:\/\/(?:(?:www|api|webapi)\.)?(?:sci\.gov\.in|escr\.supremecourt\.gov\.in)\//i.test(x.officialUrl))reject("Unverified official URL");
  }else if(x.benchStatus!=="synthetic")reject("Synthetic metadata must be labelled");
});
export type PublicSource=z.infer<typeof sourceInput>;
export const searchInput=z.object({
  citation:key.optional(),
  country:z.enum(["IN","GB","US"]),jurisdiction:key.optional(),court:key.optional(),bench:key.optional(),year:z.number().int().min(1900).max(2100).optional(),
  language:z.enum(["en","hi"]).optional(),courtLevel:z.enum(["supreme","high","appellate","trial","other"]).optional(),topic:key.optional(),statute:key.optional(),section:key.optional(),
  query:z.string().trim().min(1).max(1000),mode:z.enum(["lexical","semantic","hybrid"]).default("semantic"),limit:z.number().int().min(1).max(25).default(10),
}).strict();
export type PublicSearch=z.infer<typeof searchInput>;
