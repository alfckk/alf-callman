import { describe, expect, it } from "vitest";
import { parseCurl, shellSplit, toCurl } from "./curl";
import { parsePostmanCollection, parsePostmanEnvironment } from "./postman";
import { paramsFromUrl, urlWithParams } from "./request";
import { buildScope, resolveUrl, substitute, tokenize } from "./variables";
import type { Environment, TreeNode } from "../types";

const pairs = (rows: { key: string; value: string; enabled?: boolean }[]) => rows.map((r) => [r.key, r.value]);

describe("shellSplit", () => {
  it("handles quotes, escapes, ANSI-C strings and line continuations", () => {
    expect(shellSplit(`curl 'a b' "c \\"d\\"" e\\ f \\\n $'x\\ny'`)).toEqual(["curl", "a b", 'c "d"', "e f", "x\ny"]);
  });
});

describe("parseCurl", () => {
  it("parses a browser-style JSON POST", () => {
    const d = parseCurl(`curl 'https://api.test/users?page=2' \\
      -H 'Content-Type: application/json' \\
      -H 'Cookie: sid=1; theme=dark' \\
      --data-raw '{"name":"a"}' --compressed -k`);
    expect(d.method).toBe("POST");
    expect(d.url).toBe("https://api.test/users?page=2");
    expect(pairs(d.params)).toEqual([["page", "2"]]);
    expect(pairs(d.headers)).toEqual([["Content-Type", "application/json"]]);
    expect(pairs(d.cookies)).toEqual([["sid", "1"], ["theme", "dark"]]);
    expect(d.body).toMatchObject({ mode: "raw", rawType: "json", raw: '{"name":"a"}' });
    expect(d.settings.verifySsl).toBe(false);
  });

  it("parses form-urlencoded data, basic auth and explicit methods", () => {
    const d = parseCurl(`curl -XPUT --url=http://x.test -u user:pw -d 'a=1' -d 'b=hello+world' --data-urlencode 'c=x&y'`);
    expect(d.method).toBe("PUT");
    expect(d.url).toBe("http://x.test");
    expect(pairs(d.headers)).toEqual([["Authorization", `Basic ${btoa("user:pw")}`]]);
    expect(d.body.mode).toBe("url-encoded");
    expect(pairs(d.body.urlEncoded)).toEqual([["a", "1"], ["b", "hello world"], ["c", "x&y"]]);
  });

  it("parses multipart forms and -G", () => {
    const form = parseCurl(`curl http://x.test/upload -F 'name=doc' -F 'file=@/tmp/a.png;type=image/png'`);
    expect(form.method).toBe("POST");
    expect(form.body.formData.map((f) => [f.key, f.value, !!f.isFile])).toEqual([
      ["name", "doc", false],
      ["file", "/tmp/a.png", true],
    ]);
    const get = parseCurl(`curl -G http://x.test/search -d q=cats`);
    expect(get.method).toBe("GET");
    expect(get.url).toBe("http://x.test/search?q=cats");
  });

  it("rejects non-curl input", () => {
    expect(() => parseCurl("wget http://x")).toThrow();
  });

  it("round-trips through toCurl", () => {
    const original = parseCurl(`curl -X PATCH 'https://api.test/x' -H 'X-A: it'\\''s' --data-raw '{"a":1}'`);
    const again = parseCurl(toCurl(original));
    expect(again.method).toBe("PATCH");
    expect(pairs(again.headers)).toEqual([
      ["X-A", "it's"],
      ["Content-Type", "application/json"],
    ]);
    expect(again.body.raw).toBe('{"a":1}');
  });
});

describe("postman", () => {
  const collection = {
    info: { name: "Shop", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    variable: [{ key: "base", value: "https://shop.test" }],
    auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}" }] },
    item: [
      {
        name: "Orders",
        item: [
          {
            name: "Create order",
            request: {
              method: "POST",
              header: [{ key: "X-Off", value: "1", disabled: true }],
              url: { raw: "{{base}}/orders?draft=true", query: [{ key: "debug", value: "1", disabled: true }] },
              body: { mode: "raw", raw: '{"id":1}', options: { raw: { language: "json" } } },
            },
          },
        ],
      },
      { name: "Health", request: "{{base}}/health" },
      {
        name: "Upload",
        request: {
          method: "POST",
          url: "{{base}}/upload",
          body: { mode: "formdata", formdata: [{ key: "f", type: "file", src: "/tmp/x" }, { key: "t", value: "v" }] },
        },
      },
    ],
  };

  it("converts a v2.1 collection into an import tree", () => {
    const root = parsePostmanCollection(collection);
    expect(root.kind).toBe("collection");
    expect(root.name).toBe("Shop");
    const data = root.data as { variables: { key: string; value: string }[]; headers: { key: string; value: string }[] };
    expect(pairs(data.variables)).toEqual([["base", "https://shop.test"]]);
    expect(pairs(data.headers)).toEqual([["Authorization", "Bearer {{token}}"]]);

    const [orders, health, upload] = root.children!;
    expect(orders.kind).toBe("folder");
    const create = orders.children![0].data as ReturnType<typeof parseCurl>;
    expect(create.method).toBe("POST");
    expect(create.url).toBe("{{base}}/orders?draft=true");
    expect(create.params.map((p) => [p.key, p.enabled])).toEqual([
      ["draft", true],
      ["debug", false],
    ]);
    expect(create.headers[0].enabled).toBe(false);
    expect(create.body).toMatchObject({ mode: "raw", rawType: "json" });
    expect((health.data as ReturnType<typeof parseCurl>).url).toBe("{{base}}/health");
    expect((upload.data as ReturnType<typeof parseCurl>).body.formData.map((f) => !!f.isFile)).toEqual([true, false]);
  });

  it("converts environments", () => {
    const env = parsePostmanEnvironment({ name: "Dev", values: [{ key: "a", value: "1", enabled: false }] });
    expect(env.name).toBe("Dev");
    expect(env.variables[0]).toMatchObject({ key: "a", value: "1", enabled: false });
  });
});

describe("url params", () => {
  it("syncs both ways and keeps disabled params", () => {
    const params = paramsFromUrl("http://x/a?b=1&c#h", []);
    expect(pairs(params)).toEqual([["b", "1"], ["c", ""]]);
    params[0].enabled = false;
    expect(urlWithParams("http://x/a?b=1&c#h", params)).toBe("http://x/a?c#h");
  });
});

describe("variables", () => {
  const kv = (key: string, value: string) => ({ id: key, key, value, enabled: true });
  const nodes: TreeNode[] = [
    { id: "c", parentId: null, kind: "collection", name: "C", sort: 0, data: { variables: [kv("a", "col"), kv("b", "col")] } },
    { id: "f", parentId: "c", kind: "folder", name: "F", sort: 0, data: { variables: [kv("b", "folder")] } },
    { id: "r", parentId: "f", kind: "request", name: "R", sort: 0, data: {} },
  ];
  const envs: Environment[] = [
    { id: "globals", name: "Globals", sort: 0, variables: [kv("a", "global"), kv("g", "{{b}}!")] },
    { id: "dev", name: "Dev", sort: 1, variables: [kv("a", "dev")] },
  ];

  it("applies backend precedence", () => {
    const scope = buildScope(nodes, envs, "r", "dev");
    expect(scope.get("a")).toEqual({ value: "dev", source: "environment" });
    expect(scope.get("b")?.value).toBe("folder");
    expect(substitute("{{a}}/{{g}}/{{nope}}", scope)).toBe("dev/folder!/{{nope}}");
  });

  it("prefixes paths with a base url, inner folders winning", () => {
    const withField: TreeNode[] = [
      { id: "c", parentId: null, kind: "collection", name: "C", sort: 0, data: { baseUrl: "https://api.example.com/", variables: [kv("base", "https://ignored")], headers: [] } },
      { id: "f", parentId: "c", kind: "folder", name: "F", sort: 0, data: { baseUrl: "https://folder.example", variables: [], headers: [] } },
      { id: "r", parentId: "f", kind: "request", name: "R", sort: 0, data: {} },
    ];
    const scope = buildScope(withField, [], "r", null);
    expect(resolveUrl("/users", scope)).toBe("https://folder.example/users");
    expect(resolveUrl("{{baseUrl}}/x", scope)).toBe("https://folder.example/x");
    expect(resolveUrl("https://other/x", scope)).toBe("https://other/x");

    const withVar: TreeNode[] = [
      { id: "c", parentId: null, kind: "collection", name: "C", sort: 0, data: { variables: [kv("base", "https://from-var")], headers: [] } },
      { id: "r", parentId: "c", kind: "request", name: "R", sort: 0, data: {} },
    ];
    expect(resolveUrl("/v1", buildScope(withVar, [], "r", null))).toBe("https://from-var/v1");
  });

  it("tokenizes for highlighting", () => {
    const scope = buildScope(nodes, envs, undefined, null);
    expect(tokenize("x{{a}}{{zz}}{{$guid}}", scope).map((s) => s.variable?.resolved)).toEqual([undefined, true, false, true]);
  });
});
