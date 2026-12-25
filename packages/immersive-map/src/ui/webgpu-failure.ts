// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import type { WebGPUUnavailableError } from "../render/core/gpu-context.ts";

/**
 * What stands in the map's place when the browser gives it no WebGPU: the
 * map draws with WebGPU alone, so without it there is nothing to draw. The
 * element fills the container and tells the person looking at the page
 * that their browser cannot show the map, and what to do about it.
 */
export function showWebGPUFailure(container: HTMLElement, error: WebGPUUnavailableError, isSecureContext: boolean = globalThis.isSecureContext): HTMLElement {
  const element = document.createElement("div");
  element.dataset.immersiveMapWebgpuFailure = "";
  element.setAttribute("role", "alert");
  element.style.cssText =
    "box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:24px;overflow:auto;" +
    "background:#f4f4f5;color:#27272a;font:14px/1.4 system-ui,sans-serif;text-align:center";
  const title = document.createElement("strong");
  title.textContent = "This browser cannot show the map";
  const message = document.createElement("span");
  message.textContent = webGPUFailureMessage(error.reason, isSecureContext);
  element.append(title, message);
  container.append(element);
  return element;
}

/**
 * What to tell the person, by what is missing. A browser gives a page
 * WebGPU only in a secure context, so a page opened over plain HTTP has
 * none in a browser that has it.
 */
export function webGPUFailureMessage(reason: WebGPUUnavailableError["reason"], isSecureContext: boolean): string {
  if (reason === "noDevice") return "The map is drawn with WebGPU, which is turned off in this browser or does not run on this device's graphics.";
  if (!isSecureContext) return "The map is drawn with WebGPU, which a browser gives only to a page opened over HTTPS.";
  return "The map is drawn with WebGPU, which this browser does not have. Update the browser or open the page in another one.";
}
