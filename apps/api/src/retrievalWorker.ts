import "dotenv/config";
import { closeDatabase } from "./db/index.js";
import { getLocalRetrievalEmbedder,disposeLocalRetrievalEmbedder } from "./services/retrievalEmbeddingRuntime.js";
import { runOneRetrievalIndex } from "./services/retrievalIndex.js";

async function main(){
  if(process.env.VERCEL||process.env.LEXORA_RETRIEVAL_ENABLED!=="1")throw new Error("RETRIEVAL_WORKER_DISABLED");
  const embedder=await getLocalRetrievalEmbedder(); // fail before any claim if assets cannot verify
  const state=await runOneRetrievalIndex(embedder);
  console.info("Lexora retrieval worker "+state);
}
// A dedicated one-job process, not an HTTP route or a continuously polling resident.
// Operator must enforce a hard OS/container timeout; this timer is a second layer.
const deadline=setTimeout(()=>{console.error("Lexora retrieval worker exceeded time budget");process.exit(1);},150_000);
try{await main();}catch{console.error("Lexora retrieval worker unavailable");process.exitCode=1;}
finally{await disposeLocalRetrievalEmbedder();await closeDatabase();clearTimeout(deadline);}
