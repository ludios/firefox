"use strict";

// The restrictedDomains pref is read once, early.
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

function addCookie(host, name) {
  Services.cookies.add(
    host,
    "/",
    name,
    "value",
    true,
    true,
    true,
    Number.MAX_SAFE_INTEGER,
    {},
    Ci.nsICookie.SAMESITE_UNSET,
    Ci.nsICookie.SCHEME_HTTPS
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
