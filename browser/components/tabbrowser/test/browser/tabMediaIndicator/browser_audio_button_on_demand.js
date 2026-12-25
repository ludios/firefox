/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const TEST_CASES = [
  {
    attributes: ["muted"],
    description: "muting",
    toggle: tab => tab.toggleMuteAudio(),
  },
  {
    attributes: ["soundplaying"],
    description: "sound",
    toggle: tab => tab.toggleAttribute("soundplaying"),
  },
  {
    attributes: ["activemedia-blocked", "pinned"],
    description: "blocked media in a pinned tab",
    toggle(tab) {
      if (tab.pinned) {
        gBrowser.unpinTab(tab);
      } else {
        gBrowser.pinTab(tab);
      }
      tab.toggleAttribute("activemedia-blocked");
    },
  },
];

add_task(async function test_audio_button_is_created_on_demand() {
  for (const { attributes, description, toggle } of TEST_CASES) {
    info(`Test ${description}`);
    const tab = BrowserTestUtils.addTab(gBrowser, "about:blank");
    ok(
      !tab.querySelector(".tab-audio-button"),
      "A tab without media has no audio button"
    );

    toggle(tab);
    const buttons = tab.querySelectorAll(".tab-audio-button");
    is(buttons.length, 1, "The tab has an audio button");
    is(tab.audioButton, buttons[0], "The tab's getter returns the button");
    is(
      buttons[0].nextElementSibling,
      tab.querySelector(".tab-label-container"),
      "The button is in front of the label"
    );
    for (const attribute of attributes) {
      ok(
        buttons[0].hasAttribute(attribute),
        `The button inherits ${attribute}`
      );
    }

    toggle(tab);
    for (const attribute of attributes) {
      ok(
        !buttons[0].hasAttribute(attribute),
        `The button doesn't have ${attribute} anymore`
      );
    }

    toggle(tab);
    is(
      tab.querySelectorAll(".tab-audio-button").length,
      1,
      "The tab still has only one audio button"
    );
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function test_attribute_set_before_the_tab_is_connected() {
  const tab = document.createXULElement("tab", { is: "tabbrowser-tab" });
  is(tab.audioButton, null, "A tab without content has no audio button");
  tab.setAttribute("muted", "true");
  tab.initialize();
  is(
    tab.querySelector(".tab-audio-button")?.getAttribute("muted"),
    "true",
    "The button inherits an attribute that the tab already had"
  );
});
