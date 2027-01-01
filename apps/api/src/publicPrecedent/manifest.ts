import { z } from "zod";

const entry = z.object({
  path: z.string().regex(/^\d{4}_\d{1,6}_\d{1,6}_\d{1,6}$/),
  year: z.number().int().min(1950).max(2100),
  title: z.string().trim().min(1).max(2000),
  bench: z.string().trim().min(1).max(2000),
  neutralCitation: z.string().regex(/^\d{4} INSC \d{1,8}$/),
  reporterCitation: z.string().max(300).nullable(),
  decisionDate: z.string().date(),
  // Trusted digest from prior source review; never generated from bytes during ingestion.
  expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().refine(row => row.path.startsWith(row.year+"_") && row.decisionDate.startsWith(row.year+"-") && row.neutralCitation.startsWith(row.year+" "));

export type Entry = z.infer<typeof entry>;
export function parseManifest(input:unknown):Entry[]{
  const rows=z.array(entry).min(1).max(750).parse(input);
  const byPath=new Map<string,string>(), byCitation=new Map<string,string>();
  const unique:Entry[]=[];
  for(const row of rows){
    const value=JSON.stringify(row);
    if(byPath.get(row.path)===value)continue;
    if(byPath.has(row.path)||byCitation.has(row.neutralCitation))
      throw Error("Conflicting source or citation in manifest");
    byPath.set(row.path,value);
    byCitation.set(row.neutralCitation,row.path);
    unique.push(row);
  }
  return unique;
}

export const MAX_PDF_BYTES=8_000_000;
export async function boundedPdfBytes(response:Response){
  if(!response.ok||!response.body)throw Error("PDF unavailable");
  const reader=response.body.getReader();
  const parts:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>MAX_PDF_BYTES){
        await reader.cancel();
        throw Error("PDF exceeds byte limit");
      }
      parts.push(value);
    }
  }finally{reader.releaseLock();}
  return Buffer.concat(parts);
}
export function requirePdf(data:Buffer){
  if(data.subarray(0,5).toString()!=="%PDF-")throw Error("Expected PDF");
  return data;
}
export async function boundedPdf(response:Response){ return requirePdf(await boundedPdfBytes(response)); }
