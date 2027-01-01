// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The tile workers' Wasm module, fetched and compiled once on the main thread
 * and handed to every worker (`WorkerTilePipeline`), of this pool and of the
 * later ones of the session. A compiled module is code alone: each worker
 * makes its own instance of it, with its own memory.
 */

const workerWasmURL = new URL("../wasm/worker_wasm/worker_wasm_bg.wasm", import.meta.url);

let shared: Promise<WebAssembly.Module> | undefined;

async function compile(): Promise<WebAssembly.Module> {
  const response = await fetch(workerWasmURL);
  if (!response.ok) throw new Error(`ImmersiveMap: the tile workers' Wasm module did not load: HTTP ${response.status} for ${response.url}`);
  // A server that names another type is read whole: streaming refuses it.
  if (response.headers.get("content-type")?.includes("application/wasm")) return WebAssembly.compileStreaming(response);
  return WebAssembly.compile(await response.arrayBuffer());
}

/** The module every tile worker shares. One that did not load is not kept: a map made later asks for it anew. */
export function sharedWorkerWasmModule(): Promise<WebAssembly.Module> {
  shared ??= compile().catch((error: unknown) => {
    shared = undefined;
    throw error;
  });
  return shared;
}
