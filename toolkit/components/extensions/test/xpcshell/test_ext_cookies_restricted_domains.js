"use strict";

Services.prefs.setStringPref(
  "extensions.webextensions.restrictedDomains",
  "restricted.example.com"
);
Services.prefs.setStringPref(
  "extensions.quarantinedDomains.list",
  "quarantined.example.com"
);

AddonTestUtils.init(this);
// Privileged extensions ignore the quarantine.
AddonTestUtils.usePrivilegedSignatures = false;

const HOSTS = [
  "allowed.example.com",
  "quarantined.example.com",
  "restricted.example.com",
];

function addCookie(
  host,
  name,
  { isSecure = true, scheme = Ci.nsICookie.SCHEME_HTTPS } = {}
) {
  Services.cookies.add(
    host,
    "/",
    name,
    "value",
    isSecure,
    true,
    true,
    Number.MAX_SAFE_INTEGER,
    {},
    Ci.nsICookie.SAMESITE_UNSET,
    scheme
  );
}

add_task(async function test_cookies_of_restricted_domains() {
  let extension = ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["cookies", "<all_urls>"] },
    async background() {
      browser.cookies.onChanged.addListener(({ cookie }) => {
        browser.test.sendMessage("changed", `${cookie.domain} ${cookie.name}`);
      });
      browser.test.onMessage.addListener(async (method, details) => {
        let result;
        try {
          result = await browser.cookies[method](details);
        } catch (e) {
          result = "error";
        }
        browser.test.sendMessage("result", result);
      });
      browser.test.sendMessage("ready");
    },
  });
  await extension.startup();
  await extension.awaitMessage("ready");
  let call = (method, details) => {
    extension.sendMessage(method, details);
    return extension.awaitMessage("result");
  };

  for (let host of HOSTS.toReversed()) {
    addCookie(host, "existing");
  }
  equal(
    await extension.awaitMessage("changed"),
    "allowed.example.com existing",
    "Only the change of the allowed cookie is reported"
  );
  addCookie(".example.com", "domain");
  equal(
    await extension.awaitMessage("changed"),
    ".example.com domain",
    "Cookies that a restricted domain shares with others are reported"
  );

  Assert.deepEqual(
    (await call("getAll", {})).map(({ domain }) => domain).sort(),
    [".example.com", "allowed.example.com"],
    "getAll leaves out the restricted domains"
  );

  for (let host of HOSTS) {
    let isAllowed = host.startsWith("allowed.");
    let url = `https://${host}/`;
    let name = "existing";

    equal(!!(await call("get", { url, name })), isAllowed, `get for ${host}`);
    equal(
      (await call("set", { url, name: "new" })) != "error",
      isAllowed,
      `set for ${host}`
    );
    equal(
      (await call("set", {
        url: `https://sub.${host}/`,
        domain: host,
        name: "shared",
      })) != "error",
      isAllowed,
      `set for ${host} from a subdomain`
    );
    equal(
      !!(await call("remove", { url, name })),
      isAllowed,
      `remove for ${host}`
    );
    equal(
      Services.cookies
        .getCookiesFromHost(host, {})
        .some(cookie => cookie.host == host && cookie.name == name),
      !isAllowed,
      `The cookie of ${host} is ${isAllowed ? "removed" : "still there"}`
    );
  }
  for (let name of ["new", "shared", "existing"]) {
    let changed = await extension.awaitMessage("changed");
    ok(changed.endsWith(`allowed.example.com ${name}`), changed);
  }

  await extension.unload();
  Services.cookies.removeAll();
});

add_task(async function test_cookies_of_guarded_urls() {
  const { setEnterpriseGuards } = ChromeUtils.importESModule(
    "resource://gre/modules/ExtensionPermissions.sys.mjs"
  );
  setEnterpriseGuards({
    "*": {
      runtime_blocked_hosts: [
        "*://*.example.net/*",
        "http://http.example.com/*",
      ],
      runtime_allowed_hosts: ["http://http.example.net/*"],
    },
  });
  registerCleanupFunction(() => setEnterpriseGuards({}));

  let http = { isSecure: false, scheme: Ci.nsICookie.SCHEME_HTTP };
  let https = { isSecure: false };
  let unknown = { isSecure: false, scheme: Ci.nsICookie.SCHEME_UNSET };
  addCookie("http.example.net", "allowed", http);
  addCookie("http.example.net", "secure");
  addCookie("http.example.net", "allowed-unknown", unknown);
  addCookie("https.example.net", "blocked", https);
  addCookie("http.example.com", "blocked", http);
  addCookie("http.example.com", "allowed-https", https);

  let extension = ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["cookies", "<all_urls>"] },
    async background() {
      let cookies = await browser.cookies.getAll({});
      browser.test.sendMessage(
        "cookies",
        cookies.map(({ domain, name }) => `${domain} ${name}`).sort()
      );
      let url = "http://http.example.net/";
      let cookie = await browser.cookies.set({ url, name: "new" });
      browser.test.assertEq("new", cookie?.name, "The cookie is returned");
      await browser.test.assertRejects(
        browser.cookies.set({
          url: "http://sub.http.example.com/",
          domain: "http.example.com",
          name: "new",
        }),
        /Permission denied to set cookie/,
        "A cookie for the pages of a guarded parent domain"
      );
      browser.test.sendMessage("done");
    },
  });
  await extension.startup();
  Assert.deepEqual(
    await extension.awaitMessage("cookies"),
    [
      "http.example.com allowed-https",
      "http.example.net allowed",
      "http.example.net allowed-unknown",
    ],
    "The scheme of the pages matters"
  );
  await extension.awaitMessage("done");
  await extension.unload();
  Services.cookies.removeAll();
});
