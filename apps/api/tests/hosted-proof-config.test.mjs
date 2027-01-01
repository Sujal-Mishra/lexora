import test from "node:test";
import assert from "node:assert/strict";
import {proofConfig} from "../scripts/prove-vercel-hosted.mjs";

const safe={
  LEXORA_RUN_HOSTED_PROOF:"1",
  LEXORA_PROOF_ORIGIN:"https://lexora-abc123-tenant-projects.vercel.app",
  LEXORA_PROOF_EXPECTED_DEPLOYMENT_HOST:"lexora-abc123-tenant-projects.vercel.app",
  LEXORA_PROOF_DATABASE_URL:"postgresql://fixture:fake-password@ep-proof.us-east-1.aws.neon.tech/lexora?sslmode=require",
  LEXORA_PROOF_EXPECTED_DB_HOST:"ep-proof.us-east-1.aws.neon.tech",
  LEXORA_PROOF_TENANT_ID:"00000000-0000-4000-8000-000000000001",
  LEXORA_PROOF_USER_ID:"00000000-0000-4000-8000-000000000002",
  LEXORA_PROOF_CHAMBER:"Synthetic hosted proof fixture",
  LEXORA_PROOF_EXPECTED_STORE_ID:"abc123",
  LEXORA_PROOF_BLOB_TOKEN:"vercel_blob_rw_abc123_fake",
  LEXORA_PROOF_BLOB_MARKER:"lexora-private-check/00000000-0000-4000-8000-000000000003.txt",
  LEXORA_PROOF_DEVELOPER_NAME:"synthetic-proof-fixture",
  LEXORA_PROOF_DEVELOPER_PASSWORD:"fake-password-no-secret",
};
test("hosted smoke accepts an explicitly scoped synthetic target only",()=>{
  assert.equal(proofConfig(safe).mode,"queue");
  assert.equal(proofConfig({...safe,LEXORA_PROOF_MODE:"schedule"}).mode,"schedule");
});
for(const [name,patch] of [
  ["no opt-in",{LEXORA_RUN_HOSTED_PROOF:"0"}],
  ["production alias",{LEXORA_PROOF_ORIGIN:"https://lexora.vercel.app",LEXORA_PROOF_EXPECTED_DEPLOYMENT_HOST:"lexora.vercel.app"}],
  ["moving branch alias",{LEXORA_PROOF_ORIGIN:"https://lexora-git-dev-tenant-projects.vercel.app",LEXORA_PROOF_EXPECTED_DEPLOYMENT_HOST:"lexora-git-dev-tenant-projects.vercel.app"}],
  ["unexpected deployment",{LEXORA_PROOF_EXPECTED_DEPLOYMENT_HOST:"other.example"}],
  ["wrong DB host",{LEXORA_PROOF_EXPECTED_DB_HOST:"ep-other.us-east-1.aws.neon.tech"}],
  ["missing DB TLS",{LEXORA_PROOF_DATABASE_URL:safe.LEXORA_PROOF_DATABASE_URL.replace("sslmode=require","sslmode=disable")}],
  ["wrong DB schema host",{LEXORA_PROOF_DATABASE_URL:safe.LEXORA_PROOF_DATABASE_URL.replace("/lexora?","/other?")}],
  ["invalid fixture tenant",{LEXORA_PROOF_TENANT_ID:"not-uuid"}],
  ["non-synthetic fixture",{LEXORA_PROOF_CHAMBER:"Real chamber"}],
  ["wrong private store",{LEXORA_PROOF_EXPECTED_STORE_ID:"xyz987"}],
  ["wrong private marker",{LEXORA_PROOF_BLOB_MARKER:"blob/final/something"}],
  ["real username",{LEXORA_PROOF_DEVELOPER_NAME:"admin"}],
  ["unsupported mode",{LEXORA_PROOF_MODE:"production"}],
]) test("hosted smoke refuses "+name,()=>assert.throws(()=>proofConfig({...safe,...patch})));
