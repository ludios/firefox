/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  Sqlite: "resource://gre/modules/Sqlite.sys.mjs",
  TrafficLogFile:
    "moz-src:///browser/components/trafficlog/TrafficLogFile.sys.mjs",
  TrafficLogRecorder:
    "moz-src:///browser/components/trafficlog/TrafficLogRecorder.sys.mjs",
});

ChromeUtils.defineLazyGetter(lazy, "webSocketEvents", () =>
  Cc["@mozilla.org/websocketevent/service;1"].getService(
    Ci.nsIWebSocketEventService
  )
);

const PREF_SITES = "browser.trafficlog.sites";
const PREF_DIRECTORY = "browser.trafficlog.directory";

const HTTP_TOPICS = [
  "http-on-before-connect",
  "http-on-examine-response",
  "http-on-examine-cached-response",
  "http-on-examine-merged-response",
  "http-on-stop-request",
];

const WRITE_INTERVAL_MS = 1000;

/**
 * Records what websites send and receive into SQLite files, which
 * "ai-notes/Recording the traffic of chosen sites.md" describes.
 *
 * The pref browser.trafficlog.sites says which sites are recorded. A site is a
 * registrable domain, such as "example.com", and stands for everything that
 * its pages load, also from elsewhere.
 */
export const TrafficLog = {
  /** @type {Map<string, TrafficLogRecorder>} */
  _recorders: new Map(),
  _interval: null,
  _isShutdownBlocked: false,

  /** Inner window IDs for which `_webSocketListener` is registered. */
  _windowIds: new Set(),

  _lastId: 0,

  /**
   * Paths of the files of this run of Firefox, except for those that it
   * couldn't finish.
   */
  _paths: new Set(),
  _day: null,

  /** @type {Set<Promise<void>>} */
  _pending: new Set(),

  init() {
    Services.prefs.addObserver(PREF_SITES, this);
    this._update();
  },

  /** @returns {string} */
  get directory() {
    return (
      Services.prefs.getStringPref(PREF_DIRECTORY, "") ||
      PathUtils.join(PathUtils.profileDir, "traffic-log")
    );
  },

  /** @returns {Set<string>} */
  get sites() {
    let sites = new Set();
    for (let host of Services.prefs
      .getStringPref(PREF_SITES, "")
      .split(/[\s,]+/)
      .filter(Boolean)) {
      try {
        sites.add(Services.eTLD.getSchemelessSiteFromHost(host));
      } catch {
        console.error(`${PREF_SITES} contains an invalid domain: ${host}`);
      }
    }
    return sites;
  },

  /**
   * @param {nsIURI} uri
   * @returns {string|null} The site of a page, or null if it has none.
   */
  siteOf(uri) {
    return uri.schemeIs("https") || uri.schemeIs("http")
      ? Services.eTLD.getSchemelessSite(uri)
      : null;
  },

  /**
   * @param {string} site
   * @param {boolean} isRecorded
   */
  setRecorded(site, isRecorded) {
    let { sites } = this;
    if (isRecorded) {
      sites.add(site);
    } else {
      sites.delete(site);
    }
    Services.prefs.setStringPref(PREF_SITES, [...sites].join(" "));
  },

  _update() {
    let { sites } = this;
    for (let site of this._recorders.keys()) {
      if (!sites.has(site)) {
        this._stop(site, "switched off");
      }
    }
    for (let site of sites) {
      if (!this._recorders.has(site)) {
        this._start(site);
      }
    }
  },

  _start(site) {
    if (!this._isShutdownBlocked) {
      lazy.Sqlite.shutdown.addBlocker("TrafficLog: finish the recordings", () =>
        this._shutDown()
      );
      this._isShutdownBlocked = true;
    }
    if (!this._recorders.size) {
      for (let topic of [...HTTP_TOPICS, "window-global-destroyed"]) {
        Services.obs.addObserver(this, topic);
      }
      this._interval = lazy.setInterval(() => this._write(), WRITE_INTERVAL_MS);
    }
    this._recorders.set(site, new lazy.TrafficLogRecorder(this, site));
  },

  _stop(site, reason) {
    this._recorders.get(site).stop(reason);
    this._recorders.delete(site);
    if (!this._recorders.size) {
      for (let topic of [...HTTP_TOPICS, "window-global-destroyed"]) {
        Services.obs.removeObserver(this, topic);
      }
      lazy.clearInterval(this._interval);
      for (let id of this._windowIds) {
        this._stopListeningToWebSockets(id);
      }
    }
  },

  async _shutDown() {
    Services.prefs.removeObserver(PREF_SITES, this);
    for (let site of this._recorders.keys()) {
      this._stop(site, "shutdown");
    }
    await Promise.all(this._pending);
  },

  observe(subject, topic, data) {
    // An exception would reach the code that sends the request.
    try {
      switch (topic) {
        case "nsPref:changed":
          this._update();
          break;
        case "window-global-destroyed":
          this._stopListeningToWebSockets(subject.innerWindowId);
          break;
        default:
          this._observeChannel(subject, topic);
      }
    } catch (e) {
      console.error(`TrafficLog failed at ${topic} ${data ?? ""}:`, e);
    }
  },

  _observeChannel(channel, topic) {
    if (!(channel instanceof Ci.nsIHttpChannel)) {
      return;
    }
    let partitionKey = channel.loadInfo?.cookieJarSettings?.partitionKey;
    let recorder =
      partitionKey &&
      this._recorders.get(
        ChromeUtils.getBaseDomainFromPartitionKey(partitionKey)
      );
    if (
      !recorder ||
      channel.QueryInterface(Ci.nsIPrivateBrowsingChannel).isChannelPrivate
    ) {
      return;
    }
    switch (topic) {
      case "http-on-before-connect":
        recorder.onRequest(channel);
        break;
      case "http-on-examine-response":
        recorder.onResponse(channel, "network");
        break;
      case "http-on-examine-cached-response":
        recorder.onResponse(channel, "cache");
        break;
      case "http-on-examine-merged-response":
        recorder.onResponse(channel, "revalidated");
        break;
      case "http-on-stop-request":
        recorder.onStop(channel);
        break;
    }
  },

  /**
   * @param {number} innerWindowId
   *   0 stands for all workers.
   */
  listenToWebSockets(innerWindowId) {
    if (!this._windowIds.has(innerWindowId)) {
      lazy.webSocketEvents.addListener(innerWindowId, this._webSocketListener);
      this._windowIds.add(innerWindowId);
    }
  },

  _stopListeningToWebSockets(innerWindowId) {
    if (this._windowIds.delete(innerWindowId)) {
      lazy.webSocketEvents.removeListener(
        innerWindowId,
        this._webSocketListener
      );
    }
  },

  _webSocketListener: {
    QueryInterface: ChromeUtils.generateQI(["nsIWebSocketEventListener"]),
    webSocketCreated() {},
    webSocketOpened() {},
    webSocketMessageAvailable() {},
    webSocketClosed() {},
    frameReceived(_serial, channelId, frame) {
      TrafficLog._onFrame(channelId, "received", frame);
    },
    frameSent(_serial, channelId, frame) {
      TrafficLog._onFrame(channelId, "sent", frame);
    },
  },

  _onFrame(channelId, direction, frame) {
    for (let recorder of this._recorders.values()) {
      recorder.onFrame(channelId, direction, frame);
    }
  },

  /** @returns {number} An ID that is unique within this run of Firefox. */
  nextId() {
    return ++this._lastId;
  },

  /**
   * @param {string} site
   * @returns {TrafficLogFile}
   */
  createFile(site) {
    let file = new lazy.TrafficLogFile(this.directory, site);
    this._paths.add(file.path);
    return file;
  },

  /**
   * @param {TrafficLogFile} file
   * @param {string} reason
   */
  finishFile(file, reason) {
    this._waitFor(
      file.finish(reason).catch(e => {
        console.error(`Can't finish the recording ${file.path} yet:`, e);
        this._paths.delete(file.path);
      })
    );
  },

  _waitFor(promise) {
    this._pending.add(promise);
    promise.finally(() => this._pending.delete(promise));
  },

  _write() {
    let day = lazy.TrafficLogFile.dayOf(new Date());
    if (this._day != day) {
      this._day = day;
      this._waitFor(
        lazy.TrafficLogFile.finishLeftovers(this.directory, this._paths).catch(
          console.error
        )
      );
    }
    for (let [site, recorder] of this._recorders) {
      recorder.write().catch(e => {
        if (this._recorders.get(site) == recorder) {
          this._onWriteFailed(site, e);
        }
      });
    }
  },

  _onWriteFailed(site, error) {
    console.error(`Can't record ${site} any more:`, error);
    this._stop(site, "write failed");
    this.setRecorded(site, false);
    Services.obs.notifyObservers(null, "trafficlog-failed", site);
  },
};
