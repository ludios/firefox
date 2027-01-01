/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { Sqlite } = ChromeUtils.importESModule(
  "resource://gre/modules/Sqlite.sys.mjs"
);
const { TrafficLog } = ChromeUtils.importESModule(
  "moz-src:///browser/components/trafficlog/TrafficLog.sys.mjs"
);

const PREF_SITES = "browser.trafficlog.sites";
const PREF_DIRECTORY = "browser.trafficlog.directory";

const FOLDER = "browser/browser/components/trafficlog/test/browser/";
const SERVER = `https://example.com/${FOLDER}server.sjs`;
// Another site than example.com.
const OTHER_SERVER = `https://example.org/${FOLDER}server.sjs`;
const SOCKET = `wss://example.com/${FOLDER}file_echo`;
const PAGE = `${SERVER}?case=page`;

let gDirectory;

add_setup(async () => {
  gDirectory = await IOUtils.createUniqueDirectory(
    PathUtils.tempDir,
    "trafficlog-test"
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      [PREF_SITES, ""],
      [PREF_DIRECTORY, gDirectory],
    ],
  });
  registerCleanupFunction(async () => {
    await IOUtils.remove(gDirectory, { recursive: true });
  });
});

/**
 * Switches all recording off.
 */
async function stopRecording() {
  Services.prefs.setStringPref(PREF_SITES, "");
  await Promise.all(TrafficLog._pending);
}

/**
 * @param {string} site
 * @param {string} [directory]
 * @returns {Promise<string[]>} Paths of everything in the site's directory.
 */
async function getFiles(site, directory = gDirectory) {
  let paths = await IOUtils.getChildren(PathUtils.join(directory, site), {
    ignoreAbsent: true,
  });
  return paths.sort();
}

/**
 * Reads all tables of a finished recording, and removes it.
 *
 * @param {string} path
 * @returns {Promise<object>} Table name => its rows
 */
async function takeRecording(path) {
  let connection = await Sqlite.openConnection({ path });
  let tables = {};
  for (let name of [
    "recording",
    "exchange",
    "body",
    "body_chunk",
    "websocket_message",
  ]) {
    let columns = await connection.execute(
      "SELECT name FROM pragma_table_info(:name)",
      { name }
    );
    let rows = await connection.execute(`SELECT * FROM ${name} ORDER BY rowid`);
    tables[name] = rows.map(row =>
      Object.fromEntries(
        columns.map((column, i) => [
          column.getResultByIndex(0),
          row.getResultByIndex(i),
        ])
      )
    );
  }
  await connection.close();
  await IOUtils.remove(path);
  return tables;
}

// Takes the only recording of example.com.
async function takeOnlyRecording(directory = gDirectory) {
  let files = await getFiles("example.com", directory);
  is(files.length, 1, "There is one file");
  return takeRecording(files[0]);
}

function getBody(tables, id) {
  let bytes = tables.body_chunk
    .filter(chunk => chunk.body == id)
    .flatMap(chunk => Array.from(chunk.data));
  return new Uint8Array(bytes);
}

function getText(tables, id) {
  return new TextDecoder().decode(getBody(tables, id));
}

/**
 * @param {object} tables
 * @param {string} name
 *   The parameter `case` of server.sjs.
 * @returns {object[]} The exchanges with it.
 */
function getCase(tables, name) {
  return tables.exchange.filter(
    row => new URL(row.url).searchParams.get("case") == name
  );
}

function getHeaders(json) {
  return new Headers(JSON.parse(json));
}

// Lets the page in a browser fetch something, and returns the text.
function fetchIn(browser, url, options = {}) {
  return SpecialPowers.spawn(
    browser,
    [url, options],
    async (fetchUrl, fetchOptions) => {
      let response = await content.fetch(fetchUrl, fetchOptions);
      return response.text();
    }
  );
}
