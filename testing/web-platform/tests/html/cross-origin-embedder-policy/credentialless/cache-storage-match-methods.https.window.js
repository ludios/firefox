// META: timeout=long
// META: script=/common/get-host-info.sub.js
// META: script=/common/utils.js
// META: script=/common/dispatcher/dispatcher.js
// META: script=./resources/common.js

// Every way to read a response from the Cache API has to check it with
// Cross-Origin-Resource-Policy, in the same way as Cache.match(url).

const context_none = environments["document"](coep_none)[0];
const context_credentialless = environments["document"](coep_credentialless)[0];
const context_credentialless_2 = environments["document"](coep_credentialless)[0];
const context_require_corp = environments["document"](coep_require_corp)[0];

// |url| is the URL of the last response in |cache|.
const methods = [
  "cache.match(url)",
  "cache.match((await cache.keys()).pop())",
  "cache.matchAll(url)",
  "cache.matchAll(url, { ignoreSearch: true })",
  "cache.matchAll()",
  "caches.match(url)",
  "caches.match(url, { ignoreSearch: true, cacheName: name })",
];

const omit = { credentials: "omit", headers: "" };
const include = { credentials: "include", headers: "" };
const include_corp = {
  credentials: "include",
  headers: "|header(cross-origin-resource-policy,cross-origin)",
};
const include_invalid_corp = {
  credentials: "include",
  headers: "|header(cross-origin-resource-policy,invalid)",
};

const matchTest = (description, storer, retriever, resources, method, expectation) => {
  promise_test_parallel(async test => {
    const name = token();
    test.add_cleanup(() => { caches.delete(name); });
    const requests = resources.map(({ credentials, headers }) => ({
      url: `${get_host_info().HTTPS_REMOTE_ORIGIN}/common/square.png?pipe=${headers}&${token()}`,
      credentials,
    }));

    send(storer, `
      const cache = await caches.open("${name}");
      for (const { url, credentials } of ${JSON.stringify(requests)}) {
        const request = new Request(url, { mode: "no-cors", credentials });
        await cache.put(request, await fetch(request));
      }
      send("${name}", "stored");
    `);
    assert_equals(await receive(name), "stored");

    send(retriever, `
      const name = "${name}";
      const url = "${requests.at(-1).url}";
      const cache = await caches.open(name);
      let result;
      try {
        const responses = [await ${method}].flat();
        result = responses.map(response => response.type).join();
      } catch (error) {
        result = error.name;
      }
      send(name, result);
    `);
    assert_equals(await receive(name), expectation);
  }, `${description}: ${method}`);
};

for (const method of methods) {
  const ignores_url = method.includes("matchAll()") || method.includes("matchAll(url, {");
  const types = count => Array(ignores_url ? count : 1).fill("opaque").join();

  matchTest("unsafe-none => unsafe-none", context_none, context_none,
            [omit, include], method, types(2));
  matchTest("unsafe-none => require-corp", context_none, context_require_corp,
            [include], method, "TypeError");
  matchTest("unsafe-none => require-corp + CORP", context_none, context_require_corp,
            [include_corp], method, "opaque");
  matchTest("unsafe-none => require-corp + invalid CORP", context_none, context_require_corp,
            [include_invalid_corp], method, "TypeError");
  matchTest("unsafe-none => credentialless", context_none, context_credentialless,
            [include], method, "TypeError");
  matchTest("unsafe-none => credentialless (omit)", context_none, context_credentialless,
            [omit], method, "opaque");
  matchTest("unsafe-none => credentialless + CORP", context_none, context_credentialless,
            [omit, include_corp], method, types(2));
  matchTest("unsafe-none => credentialless + invalid CORP", context_none, context_credentialless,
            [include_invalid_corp], method, "TypeError");
  matchTest("credentialless => credentialless", context_credentialless_2, context_credentialless,
            [include], method, "opaque");
  if (!method.startsWith("caches.match(url, {")) {
    matchTest("unsafe-none => credentialless (omit, include)", context_none, context_credentialless,
              [omit, include], method, "TypeError");
  }
}
