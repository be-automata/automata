import { inspect } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DBUserMessage } from "@terragon/shared";

import { generateThreadName } from "./generate-thread-name";

const { generateObject } = vi.hoisted(() => ({ generateObject: vi.fn() }));

vi.mock("ai", () => ({ generateObject }));

// The shared test setup replaces this module with a stub for every other
// suite; this file is the one that must run the real code.
vi.unmock("@/server-lib/generate-thread-name");

const MARKER = "MARKER-do-not-log-this-message-text";

const MESSAGE: DBUserMessage = {
  type: "user",
  model: null,
  parts: [{ type: "text", text: `please fix ${MARKER} today` }],
};

function renderedConsoleLines(
  spies: Array<ReturnType<typeof vi.spyOn>>,
): string[] {
  return spies.flatMap((spy) =>
    spy.mock.calls.map((args) =>
      inspect(args, { depth: 8, breakLength: Infinity }),
    ),
  );
}

describe("generateThreadName logging", () => {
  let spies: Array<ReturnType<typeof vi.spyOn>>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    generateObject.mockReset();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    spies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      errorSpy,
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not log the message text when the name is generated", async () => {
    generateObject.mockResolvedValue({
      object: { name: "Fix bug" },
      response: { id: "resp-1" },
    });

    await expect(generateThreadName(MESSAGE)).resolves.toBe("Fix bug");

    for (const line of renderedConsoleLines(spies)) {
      expect(line).not.toContain(MARKER);
    }
  });

  it("logs a description of the failure, never the error object", async () => {
    const error = Object.assign(new Error("request failed"), {
      code: "E_UPSTREAM",
      requestBodyValues: { prompt: `Based on ${MARKER}` },
    });
    generateObject.mockRejectedValue(error);

    const name = await generateThreadName(MESSAGE);

    // The fallback is unchanged: the prompt itself.
    expect(name).toBe(`please fix ${MARKER} today`);
    expect(errorSpy).toHaveBeenCalled();
    const lines = renderedConsoleLines(spies);
    expect(lines.join("\n")).toContain("request failed");
    for (const line of lines) {
      expect(line).not.toContain(MARKER);
    }
  });
});
