// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The tile workers' Wasm module, fetched and compiled once on the main thread
 * and handed to every worker (`WorkerTilePipeline`), of this pool and of the
 * later ones of the session. A compiled module is code alone: each worker
 * makes its own instance of it, with its own memory.
 */

const workerWasmURL = new URL("../wasm/worker_wasm/worker_wasm_bg.wasm", import.meta.url);

let shared: Promise<WebAssembly.Module | undefined> | undefined;

/**
 * The URL as the page fetches it, `undefined` for one not over HTTP. Some
 * bundlers (Turbopack) put an object with a relative `href` and no protocol in
 * place of the `URL`, so it is resolved against the page.
 */
function pageURL(url: URL): URL | undefined {
  try {
    const resolved = new URL(url.href ?? String(url), globalThis.location?.href);
    return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved : undefined;
  } catch {
    return undefined;
  }
}

async function compile(url: URL, fetcher: typeof fetch): Promise<WebAssembly.Module> {
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} loading ${url.pathname}`);
  // A server that names another type is read whole: streaming refuses it.
  if (response.headers.get("content-type")?.includes("application/wasm")) return WebAssembly.compileStreaming(response);
  return WebAssembly.compile(await response.arrayBuffer());
}

/**
 * The module every worker shares. `undefined` at once where it is not read
 * over HTTP, and a promise of `undefined` where it did not load: each worker
 * then loads its own by its URL, and the next pool tries again.
 */
export function sharedWorkerWasmModule(url: URL = workerWasmURL, fetcher: typeof fetch = fetch): Promise<WebAssembly.Module | undefined> | undefined {
  if (shared !== undefined) return shared;
  const resolved = pageURL(url);
  if (resolved === undefined) return undefined;
  shared = compile(resolved, fetcher).catch(() => (shared = undefined));
  return shared;
}

/** Forgets the module, for the tests. */
export function resetSharedWorkerWasmModuleForTests(): void {
  shared = undefined;
}
