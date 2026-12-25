/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/
 */

// This checks whether autocomplete_match finds a token in titles of different
// lengths, because it skips several characters at a time.

const { MATCH_ANYWHERE, MATCH_BOUNDARY, BEHAVIOR_HISTORY, BEHAVIOR_TITLE } =
  Ci.mozIPlacesAutoComplete;

async function checkTitles(matchDiacritics) {
  Services.prefs.setBoolPref("places.search.matchDiacritics", matchDiacritics);
  const db = await PlacesUtils.promiseDBConnection();
  async function check(token, before, found, expected, matchBehavior) {
    for (let length = 0; length < 20; length++) {
      const title = "-".repeat(length) + before + found + "-".repeat(length);
      const rows = await db.executeCached(
        `SELECT AUTOCOMPLETE_MATCH(:token, 'http://mozilla.org/', :title, NULL,
                                   1, 0, 0, NULL, :matchBehavior,
                                   :searchBehavior, NULL)`,
        {
          token,
          title,
          matchBehavior,
          searchBehavior: BEHAVIOR_HISTORY | BEHAVIOR_TITLE,
        }
      );
      Assert.equal(
        !!rows[0].getResultByIndex(0),
        expected,
        `${escape(token)} in ${escape(title)}, ${matchBehavior}`
      );
    }
  }

  for (const [token, found, expected] of [
    ["k", "K", true],
    ["Key", "kEY", true],
    ["key", "kez", false],
    ["key", "ke", false],
    ["1", "1", true],
    ["1", "\x11", false],
    ["[", "{", false],
    ["@", "`", false],
    ["_", "\x7f", false],
    ["k", "\u212a", true], // Kelvin sign
    ["i", "\u0130", true], // Capital i with a dot above
    ["elan", "\u00c9lan", !matchDiacritics],
    ["\u00e9lan", "ELAN", !matchDiacritics],
    ["\u00e9lan", "\u00c9LAN", true],
    ["\u00e9lan", "e\u0301lan", !matchDiacritics],
    ["\u0434\u0430", "\u0414\u0410", true],
    ["\u0434\u0430", "\u0434\u0431", false],
    ["\u{1f98a}", "\u{1f98a}", true],
    ["\u{1f98a}", "\u{1f98b}", false],
  ]) {
    await check(token, "", found, expected, MATCH_ANYWHERE);
    await check(token, "", found, expected, MATCH_BOUNDARY);
  }

  // Word boundaries.
  for (const [before, found, expected] of [
    ["x", "key", false],
    ["X", "key", false],
    ["x", "Key", true],
    ["1", "key", true],
    ["\u00e9", "key", true],
    ["xkey-", "key", true],
    ["xkeyxkey", "x", false],
  ]) {
    await check("key", before, found, true, MATCH_ANYWHERE);
    await check("key", before, found, expected, MATCH_BOUNDARY);
  }
}

add_task(async function test_match() {
  await checkTitles(false);
  await checkTitles(true);
  Services.prefs.clearUserPref("places.search.matchDiacritics");
});
