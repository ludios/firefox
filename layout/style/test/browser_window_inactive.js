/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Checks that activating and deactivating a window restyles everything that
// depends on :-moz-window-inactive.

const RULES = `
  :where(#test *) { color: green }
  #itself:-moz-window-inactive,
  :root:-moz-window-inactive #root-descendant,
  .ancestor:-moz-window-inactive .descendant,
  .ancestor:-moz-window-inactive > :is(i, b) > .child,
  .sibling:-moz-window-inactive + .next-sibling,
  .sibling:-moz-window-inactive ~ .later-sibling,
  [data-attribute]:is(:-moz-window-inactive, #nothing),
  em:-moz-window-inactive,
  #has:has(> u:-moz-window-inactive),
  #pseudo-element:-moz-window-inactive::before { color: red }
  #pseudo-element::before { content: "" }
  #negation { color: red }
  #negation:not(:-moz-window-inactive) { color: green }
`;

const SHADOW_RULES = `
  :is(code, q), ::slotted(s) { color: green }
  code:-moz-window-inactive,
  :host(:-moz-window-inactive) q,
  ::slotted(s:-moz-window-inactive) { color: red }
`;

const TREE = [
  ["p", { id: "itself" }],
  ["p", { id: "root-descendant" }],
  [
    "div",
    { class: "ancestor" },
    ["p", {}, ["p", { class: "descendant" }]],
    ["b", {}, ["p", { class: "child" }]],
  ],
  ["p", { class: "sibling" }],
  ["p", { class: "next-sibling" }],
  ["p", { class: "later-sibling" }],
  ["p", { "data-attribute": "" }],
  ["em", {}],
  ["p", { id: "has" }, ["u", {}]],
  ["p", { id: "pseudo-element" }],
  ["p", { id: "negation" }],
];

add_task(async function () {
  let win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(() => BrowserTestUtils.closeWindow(win));
  let doc = win.document;

  let create = ([name, attributes, ...children]) => {
    let element = doc.createElement(name);
    for (let [attribute, value] of Object.entries(attributes)) {
      element.setAttribute(attribute, value);
    }
    element.append(...children.map(create));
    return element;
  };
  let test = create(["div", { id: "test" }, ...TREE]);
  doc.body.append(test);
  win.windowUtils.loadSheetUsingURIString(
    `data:text/css,${encodeURIComponent(RULES)}`,
    win.windowUtils.AUTHOR_SHEET
  );

  let host = create(["div", {}, ["s", {}]]);
  let sheet = new win.CSSStyleSheet();
  sheet.replaceSync(SHADOW_RULES);
  let shadow = host.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [sheet];
  shadow.append(...["code", "q", "slot"].map(name => create([name, {}])));
  doc.body.append(host);

  let color = (element, pseudo) => win.getComputedStyle(element, pseudo).color;
  let getColors = () => ({
    ...Object.fromEntries(
      [
        "#itself",
        "#root-descendant",
        ".descendant",
        ".child",
        ".next-sibling",
        ".later-sibling",
        "[data-attribute]",
        "em",
        "#has",
        "#negation",
      ].map(selector => [selector, color(test.querySelector(selector))])
    ),
    "::before": color(test.querySelector("#pseudo-element"), "::before"),
    "in the shadow tree": color(shadow.querySelector("code")),
    "in a tree with a matched host": color(shadow.querySelector("q")),
    slotted: color(host.firstElementChild),
  });

  for (let i = 0; i < 2; i++) {
    await SimpleTest.promiseFocus(win);
    let colors = getColors();
    Assert.deepEqual(
      Object.entries(colors).filter(([, value]) => value != "rgb(0, 128, 0)"),
      [],
      "Everything is green in the active window"
    );

    await SimpleTest.promiseFocus(window);
    colors = getColors();
    Assert.deepEqual(
      Object.entries(colors).filter(([, value]) => value != "rgb(255, 0, 0)"),
      [],
      "Everything is red in the inactive window"
    );
  }
});
