import { describe, expect, it } from "vitest";
import { describeAssertion } from "./checks";
import { parseCsv, parseDataFile } from "./data";

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, embedded newlines and CRLF", () => {
    const text = 'a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"multi\nline",\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ["a", "b", "c"],
      ["1", "x, y", 'say "hi"'],
      ["2", "multi\nline", ""],
    ]);
  });
});

describe("parseDataFile", () => {
  it("reads CSV with a header row", () => {
    expect(parseDataFile("\uFEFFuser, id\nalice,1\nbob\n")).toEqual([
      { user: "alice", id: "1" },
      { user: "bob", id: "" },
    ]);
  });

  it("reads JSON arrays and stringifies non-string values", () => {
    expect(parseDataFile('[{"user": "alice", "n": 2, "tags": ["a"]}]')).toEqual([{ user: "alice", n: "2", tags: '["a"]' }]);
  });

  it("rejects invalid input", () => {
    expect(() => parseDataFile("  ")).toThrow("empty");
    expect(() => parseDataFile("[1, 2]")).toThrow("Row 1 is not an object");
    expect(() => parseDataFile('[{"a":')).toThrow();
  });
});

describe("describeAssertion", () => {
  it("formats paths and unary operators", () => {
    expect(describeAssertion({ source: "jsonBody", path: " data.id ", op: "eq", expected: "42" })).toBe("JSON body data.id equals 42");
    expect(describeAssertion({ source: "status", path: "ignored", op: "lt", expected: "400" })).toBe("Status code < 400");
    expect(describeAssertion({ source: "header", path: "X-Id", op: "exists", expected: "x" })).toBe("Header X-Id exists");
  });
});
