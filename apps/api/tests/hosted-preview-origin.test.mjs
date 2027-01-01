import test from "node:test";
import assert from "node:assert/strict";
import {allowedWebOrigin} from "../dist/middlewares/auth.js";

const proof = "https://lexora-abc123-sandbox.vercel.app";
const alias = "https://lexora.sujikadosa.cv";
const variables = ["LEXORA_PROTECTED_PREVIEW","LEXORA_ISOLATED_HOSTED_PROOF","VERCEL_ENV","VERCEL_URL"];

function withEnv(changes, fn) {
  const before = new Map(variables.map(name=>[name,process.env[name]]));
  try {
    for(const name of variables) delete process.env[name];
    Object.assign(process.env,{LEXORA_PROTECTED_PREVIEW:"1",LEXORA_ISOLATED_HOSTED_PROOF:"1",VERCEL_ENV:"preview",VERCEL_URL:new URL(proof).hostname},changes);
    fn();
  } finally {
    for(const [name,value] of before) {
      if(value===undefined) delete process.env[name]; else process.env[name]=value;
    }
  }
}

test("browser origin matches the exact trusted unaliased synthetic deployment only",()=>{
  withEnv({},()=>{
    assert.equal(allowedWebOrigin(proof,proof+"/api/auth/login"),true);
    assert.equal(allowedWebOrigin(alias,alias+"/api/auth/login"),true);
    assert.equal(allowedWebOrigin(proof,alias+"/api/auth/login"),false);
    assert.equal(allowedWebOrigin(alias,proof+"/api/auth/login"),false);
    for(const foreign of ["https://other.vercel.app","https://lexora-other.vercel.app","https://lexora-abc123-sandbox.vercel.app.evil.test","http://lexora-abc123-sandbox.vercel.app"]) {
      assert.equal(allowedWebOrigin(foreign,foreign+"/api/auth/login"),false);
    }
    assert.equal(allowedWebOrigin(proof,proof.replace("https://","https://user@")+"/api/auth/login"),false);
  });
});

test("missing proof flag, non-preview target and malformed system host fail closed",()=>{
  for(const config of [{LEXORA_ISOLATED_HOSTED_PROOF:"0"},{VERCEL_ENV:"production"},{VERCEL_ENV:"development"},{VERCEL_ENV:""},{VERCEL_URL:""},{VERCEL_URL:proof},{VERCEL_URL:"lexora-abc123-sandbox.vercel.app:8080"},{VERCEL_URL:"lexora-abc123-sandbox.vercel.app/"}]) {
    withEnv(config,()=>assert.equal(allowedWebOrigin(proof,proof+"/api/auth/login"),false));
  }
});
