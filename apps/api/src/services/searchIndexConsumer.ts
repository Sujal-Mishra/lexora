import { handleCallback } from "@vercel/queue";
import {consumeIndexWake} from "./hostedWake.js";
import {nextRetrievalIndexDue,runOneRetrievalIndex} from "./retrievalIndex.js";
import {getLocalRetrievalEmbedder} from "./retrievalEmbeddingRuntime.js";

// The function may run 300 seconds. Stop well before that, leaving time to load the model and save.
const BUDGET_MS=180_000;
export async function indexUntilBudget(budgetMs=BUDGET_MS){
  const started=Date.now();
  const embedder=await getLocalRetrievalEmbedder(); // Fails before claiming a document if the model is missing or altered.
  for(;;){
    const left=budgetMs-(Date.now()-started);
    if(left<=0)return;
    const state=await runOneRetrievalIndex(embedder,left);
    if(state==="idle")return;
    console.info("Lexora search index "+state);
  }
}
// Private queue trigger only, separate from the document reader so neither needs the other's memory or files.
export const consumeSearchIndexQueue=handleCallback(
  async(message,metadata)=>{await consumeIndexWake(message,metadata,()=>indexUntilBudget(),nextRetrievalIndexDue);},
  {visibilityTimeoutSeconds:300,retry:(_error,metadata)=>metadata.deliveryCount>=5?{acknowledge:true}:{afterSeconds:Math.min(300,15*2**metadata.deliveryCount)}},
);
