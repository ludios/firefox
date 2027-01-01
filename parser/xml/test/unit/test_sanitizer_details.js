"use strict";

add_task(function test_shadow_tree_of_details() {
  const html = "<details><summary>title</summary><p>text</p></details>";
  const doc = new DOMParser().parseFromString(html, "text/html");
  const fragment = Cc["@mozilla.org/parserutils;1"]
    .getService(Ci.nsIParserUtils)
    .parseFragment(html, 0, false, null, doc.body);

  const details = fragment.firstChild;
  Assert.equal(details.outerHTML, html);
  Assert.equal(
    details.openOrClosedShadowRoot.innerHTML,
    doc.querySelector("details").openOrClosedShadowRoot.innerHTML,
    "The sanitizer keeps the element's own shadow tree"
  );
});
