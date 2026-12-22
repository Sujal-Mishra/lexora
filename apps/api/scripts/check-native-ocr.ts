import "dotenv/config";
import { verifyNativeTesseractRuntime, NATIVE_TESSERACT, NativeOcrError } from "../src/services/nativeTesseract.js";
try {
  const version=await verifyNativeTesseractRuntime();
  console.info("Native OCR ready: "+version+"; verified tessdata_best "+NATIVE_TESSERACT.languages+" at "+NATIVE_TESSERACT.modelRevision);
} catch(error) {
  console.error(error instanceof NativeOcrError?error.message:"Native OCR preflight failed.");process.exitCode=1;
}
