/**
 * Before Vercel traces Linux x64 functions, remove only the foreign-platform
 * binaries shipped by our two pinned native dependencies. The builder may
 * trace optional require() branches even though the Linux runtime will never
 * resolve them. Keep the exact CPU runtime, tokenizer and model unchanged.
 */
import { lstat, readFile, readdir, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ORT_VERSION = "1.31.1";
const TOKENIZERS_VERSION = "1.0.0";
const ORT_ROOT = "onnxruntime-node";
const TOKENIZER_ROOT = "tokenizers";
const ORT_NATIVE = "bin/napi-v6";
const KEEP_ORT = "linux/x64";
const KEEP_TOKENIZER = "tokenizers.linux-x64-gnu.node";
const ORT_FOREIGN = new Set(["darwin/arm64", "win32/arm64", "win32/x64", "linux/arm64"]);

function inside(root: string, candidate: string) {
  const rel = relative(root, candidate);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

async function directory(path: string) {
  const st = await lstat(path);
  if (!st.isDirectory() || st.isSymbolicLink() || await realpath(path) !== path)
    throw Error("Native dependency directory is not a real local directory.");
}

async function regular(path: string, root: string) {
  if (!inside(root, path)) throw Error("Native pruning escaped its package.");
  const st = await lstat(path);
  if (!st.isFile() || st.isSymbolicLink() || await realpath(path) !== path || st.size === 0)
    throw Error("Native dependency is not a regular nonempty file.");
  return st.size;
}

async function packageDir(modules: string, name: string, version: string) {
  const root = join(modules, name);
  await directory(root);
  const manifest = join(root, "package.json");
  await regular(manifest, root);
  const pkg = JSON.parse(await readFile(manifest, "utf8"));
  if (pkg.name !== name || pkg.version !== version)
    throw Error("Unexpected native dependency version; review the hosted pruning allowlist.");
  return root;
}

export async function pruneHostedNative(modules: string) {
  if (!isAbsolute(modules)) throw Error("Expected isolated absolute node_modules path.");
  await directory(modules);
  const ort = await packageDir(modules, ORT_ROOT, ORT_VERSION);
  const tokenizer = await packageDir(modules, TOKENIZER_ROOT, TOKENIZERS_VERSION);
  const bin = join(ort, ORT_NATIVE);
  await directory(join(ort, "bin"));
  await directory(bin);

  const keep = [
    join(bin, KEEP_ORT, "onnxruntime_binding.node"),
    join(bin, KEEP_ORT, "libonnxruntime.so.1"),
    join(tokenizer, KEEP_TOKENIZER),
  ];
  await directory(join(bin, "linux"));
  await directory(join(bin, KEEP_ORT));
  await Promise.all(keep.map(path => regular(path, modules)));

  // Build and validate the full deletion plan before unlinking anything.
  const paths: { path: string; bytes: number }[] = [];
  for (const platform of await readdir(bin)) {
    const platformDir = join(bin, platform);
    await directory(platformDir);
    for (const arch of await readdir(platformDir)) {
      const target = platform + "/" + arch, dir = join(platformDir, arch);
      await directory(dir);
      if (target === KEEP_ORT) continue;
      if (!ORT_FOREIGN.has(target)) throw Error("Unexpected ONNX native target; review the allowlist.");
      for (const file of await readdir(dir)) {
        // Built-in package payloads only. Refuse new layouts/unknown files.
        if (!/^(?:onnxruntime_binding\.node|(?:lib)?onnxruntime(?:[.\d]*)\.(?:so|dylib)(?:[.\d]*)?|onnxruntime\.dll|DirectML\.dll|dxcompiler\.dll)$/u.test(file))
          throw Error("Unexpected foreign ONNX file; review the allowlist.");
        const path = join(dir, file);
        paths.push({ path, bytes: await regular(path, ort) });
      }
    }
  }
  for (const file of await readdir(tokenizer)) {
    if (!file.endsWith(".node") || file === KEEP_TOKENIZER) continue;
    if (!/^tokenizers\.(?:android-arm(?:64|-eabi)|darwin-(?:arm64|universal|x64)|linux-(?:arm64-(?:gnu|musl)|arm-gnueabihf|x64-musl)|win32-(?:arm64|x64)-msvc)\.node$/u.test(file))
      throw Error("Unexpected foreign tokenizer binary; review the allowlist.");
    const path = join(tokenizer, file);
    paths.push({ path, bytes: await regular(path, tokenizer) });
  }

  for (const { path } of paths) await unlink(path);
  await Promise.all(keep.map(path => regular(path, modules)));
  return { removedFiles: paths.length, removedBytes: paths.reduce((sum, x) => sum+x.bytes, 0) };
}

export function assertHostedNativeTarget() {
  if (process.env.VERCEL !== "1" || process.platform !== "linux" || process.arch !== "x64" ||
      !process.report?.getReport || !(process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header?.glibcVersionRuntime)
    throw Error("Native pruning only runs in the Vercel Linux x64 glibc build.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    assertHostedNativeTarget();
    const result = await pruneHostedNative(fileURLToPath(new URL("../node_modules", import.meta.url)));
    console.log(JSON.stringify({ hostedNativePrune: result }));
  } catch (error) {
    console.error("Hosted native pruning failed: " + (error instanceof Error ? error.message : "unknown error"));
    process.exitCode = 1;
  }
}
