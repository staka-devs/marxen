import { describe, expect, it } from "vitest";
import { DEFAULT_APP_KEYS, keySequence, matchAppKeys } from "./app-keys";

describe("app keys", () => {
  it("splits key notation into keys typed by the shell", () => {
    expect(keySequence("<Space>f")).toEqual([" ", "f"]);
    expect(keySequence("gT")).toEqual(["g", "T"]);
    expect(keySequence("<lt>a<Bar>")).toEqual(["<LT>", "a", "|"]);
    expect(keySequence("<F2>")).toEqual(["<f2>"]);
  });

  it("waits on a prefix, runs a full mapping and drops anything else", () => {
    expect(matchAppKeys([" "], DEFAULT_APP_KEYS)).toEqual({ pending: true });
    expect(matchAppKeys([" ", "f"], DEFAULT_APP_KEYS)).toEqual({ command: "hints", pending: false });
    expect(matchAppKeys(["g", "T"], DEFAULT_APP_KEYS)).toEqual({ command: "tab-prev", pending: false });
    expect(matchAppKeys(["g", "t"], DEFAULT_APP_KEYS)).toEqual({ command: "tab-next", pending: false });
    expect(matchAppKeys([" ", "x"], DEFAULT_APP_KEYS)).toEqual({ pending: false });
    expect(matchAppKeys(["<F2>"], { "<f2>": "hints" })).toEqual({ command: "hints", pending: false });
  });
});
