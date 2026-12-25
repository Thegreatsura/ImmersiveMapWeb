// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { webGPUFailureMessage } from "./webgpu-failure.ts";

describe("webGPUFailureMessage", () => {
  it("tells a browser without WebGPU from a page it is kept from and from graphics it does not run on", () => {
    expect(webGPUFailureMessage("noWebGPU", true)).toContain("Update the browser");
    expect(webGPUFailureMessage("noWebGPU", false)).toContain("HTTPS");
    expect(webGPUFailureMessage("noDevice", true)).toContain("turned off");
    expect(webGPUFailureMessage("noDevice", false)).toContain("turned off");
  });
});
