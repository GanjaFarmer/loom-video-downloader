/**
 * Download Task Registry
 *
 * Provides a single source of truth for download queue state, active tasks,
 * progress tracking, and chrome.downloads bookkeeping inside the background
 * service worker.
 */

function normalizeTrialAssetKey(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function deriveTrialAssetKey(videoInfo = {}) {
  if (!videoInfo || typeof videoInfo !== 'object') return '';
  const direct = normalizeTrialAssetKey(videoInfo.assetKey || videoInfo.downloadIntentId);
  if (direct) return direct;
  const keys = [
    'videoId', 'id', 'postId', 'mediaId', 'itemId', 'playbackId',
    'url', 'downloadUrl', 'videoUrl', 'src', 'permalink', 'pageUrl', 'm3u8Url', 'manifestUrl',
  ];
  const parts = [];
  for (const key of keys) {
    const value = normalizeTrialAssetKey(videoInfo[key]);
    if (value) parts.push(value);
    if (parts.length >= 4) break;
  }
  if (!parts.length) {
    const title = normalizeTrialAssetKey(videoInfo.title || videoInfo.filename || videoInfo.fileName);
    if (title && !/^video from /i.test(title)) parts.push(title);
  }
  return parts.length ? 'asset:' + parts.join('|') : '';
}

// Same-asset admission (TXXX active-download ADR): at most one execution per asset key, from a
// synchronous pre-Auth reservation until that execution's own confirmed terminal cleanup.
export const ACTIVE_DOWNLOAD_ERROR = 'This video is already downloading.';
// No derivable asset key: admission cannot be enforced, so the start is refused (never mapped to "active").
export const MISSING_ASSET_KEY_ERROR = 'Could not identify this video. Please reload the page and try again.';

export class ActiveDownloadError extends Error {
  constructor(message = ACTIVE_DOWNLOAD_ERROR) {
    super(message);
    this.name = 'ActiveDownloadError';
  }
}

export class DownloadTaskRegistry {
  constructor(options) {
    const opts = options || {};
    this.maxConcurrent = (opts.maxConcurrent !== undefined && opts.maxConcurrent !== null)
      ? opts.maxConcurrent
      : null;
    this.items = new Map(); // downloadId -> state object
    this.queueOrder = []; // ordered list of queued download IDs
    this.chromeToDownloadId = new Map(); // chrome download id -> downloadId
    this.assetKeyToDownloadId = new Map(); // stable asset key -> owning downloadId
    this.reservations = new Map(); // asset key -> { token, downloadId|null } until owner terminal
    this.reservationCounter = 0;
    this.aliasToDownloadId = new Map(); // temporary/placeholder id -> downloadId
    this.downloadIdCounter = 0;
  }

  /**
   * Synchronously claim an asset key before any await (no await between check and set).
   * Refused while any reservation or registered execution holds the key, including an entry
   * that is cancelled but not yet confirmed terminal (still present in `items`).
   */
  reserveAssetKey(assetKey) {
    const key = normalizeTrialAssetKey(assetKey);
    if (!key) return { ok: false, reason: 'missing-asset-key', error: MISSING_ASSET_KEY_ERROR };
    if (this.reservations.has(key) || this.assetKeyToDownloadId.has(key)) {
      return { ok: false, reason: 'active', error: ACTIVE_DOWNLOAD_ERROR };
    }
    const token = `reservation_${++this.reservationCounter}`;
    this.reservations.set(key, { token, downloadId: null });
    return { ok: true, token, assetKey: key };
  }

  /**
   * Release a reservation that never became a registered execution (Auth refusal, startup or
   * queueing failure). Owner-checked by token; once bound to a live entry only that entry's
   * removal releases the key.
   */
  releaseReservation(reservation) {
    const key = normalizeTrialAssetKey(reservation?.assetKey);
    const held = key ? this.reservations.get(key) : null;
    if (!held || held.token !== reservation.token) return false;
    if (held.downloadId && this.items.has(held.downloadId)) return false;
    this.reservations.delete(key);
    return true;
  }

  generateId() {
    const counter = ++this.downloadIdCounter;
    return `download_${counter}_${Date.now()}`;
  }

  registerDownload(config) {
    const opts = config || {};
    const downloadId = (opts.id != null) ? opts.id : this.generateId();
    const existing = this.items.get(downloadId);
    const timestamp = Date.now();
    // Never return another execution's entry: a held key is refused, not joined.
    const reservation = opts.reservation || null;
    const assetKey = reservation ? normalizeTrialAssetKey(reservation.assetKey) : deriveTrialAssetKey(opts.videoInfo);
    if (reservation) {
      const held = this.reservations.get(assetKey);
      if (existing || !held || held.token !== reservation.token || held.downloadId) throw new ActiveDownloadError();
      held.downloadId = downloadId;
    } else if (assetKey && !existing) {
      if (this.reservations.has(assetKey) || this.assetKeyToDownloadId.has(assetKey)) throw new ActiveDownloadError();
      this.reservations.set(assetKey, { token: `implicit_${++this.reservationCounter}`, downloadId });
    }
    if (existing) {
      Object.assign(existing, {
        videoInfo: opts.videoInfo || existing.videoInfo,
        handler: opts.handler || existing.handler,
        handlerMethod: opts.handlerMethod || existing.handlerMethod,
        utils: (opts.utils !== undefined && opts.utils !== null) ? opts.utils : existing.utils,
        lastUpdate: timestamp,
      });
      return existing;
    }
    const entry = {
      id: downloadId,
      assetKey,
      status: 'queued',
      videoInfo: opts.videoInfo || {},
      handler: opts.handler,
      handlerMethod: opts.handlerMethod,
      utils: opts.utils,
      queueTimestamp: timestamp,
      startTime: null,
      endTime: null,
      progress: { percentage: 0, status: 'Queued', speed: '', timestamp },
      abortController: null,
      promise: null,
      error: null,
      cancelled: false,
      chromeDownloadIds: new Set(),
      lastUpdate: timestamp,
    };
    this.items.set(downloadId, entry);
    if (assetKey) this.assetKeyToDownloadId.set(assetKey, downloadId);
    if (!this.queueOrder.includes(downloadId)) {
      this.queueOrder.push(downloadId);
    }
    return entry;
  }

  has(downloadId) { return this.items.has(downloadId); }
  get(downloadId) { return this.items.get(downloadId) || null; }

  remove(downloadId) {
    const entry = this.items.get(downloadId);
    if (!entry) return null;
    this.items.delete(downloadId);
    // Owner-checked: a stale removal can never release a newer execution's key.
    if (entry.assetKey && this.assetKeyToDownloadId.get(entry.assetKey) === downloadId) this.assetKeyToDownloadId.delete(entry.assetKey);
    if (entry.assetKey && this.reservations.get(entry.assetKey)?.downloadId === downloadId) this.reservations.delete(entry.assetKey);
    this.queueOrder = this.queueOrder.filter((id) => id !== downloadId);
    const toDelete = [];
    const iter = this.chromeToDownloadId.entries();
    let item = iter.next();
    while (!item.done) {
      const chromeId = item.value[0];
      const mappedId = item.value[1];
      if (mappedId === downloadId) toDelete.push(chromeId);
      item = iter.next();
    }
    for (let i = 0; i < toDelete.length; i += 1) {
      this.chromeToDownloadId.delete(toDelete[i]);
    }
    return entry;
  }

  markActive(downloadId, options) {
    const opts = options || {};
    const entry = this.items.get(downloadId);
    if (!entry) return null;
    entry.status = 'downloading';
    entry.startTime = entry.startTime || Date.now();
    entry.abortController = opts.abortController || null;
    entry.promise = opts.promise || null;
    entry.lastUpdate = Date.now();
    this.queueOrder = this.queueOrder.filter((id) => id !== downloadId);
    return entry;
  }

  updateProgress(downloadId, update) {
    const entry = this.items.get(downloadId);
    if (!entry) return null;
    const opts = update || {};
    const ts = Date.now();
    const progress = entry.progress || { percentage: 0, status: '', speed: '', timestamp: ts };
    if (typeof opts.percentage === 'number' && Number.isFinite(opts.percentage)) {
      progress.percentage = Math.max(progress.percentage || 0, opts.percentage);
    }
    if (typeof opts.status === 'string') progress.status = opts.status;
    if (typeof opts.speed === 'string') progress.speed = opts.speed;
    if (typeof opts.downloaded === 'number' && Number.isFinite(opts.downloaded)) {
      progress.downloaded = Math.max(0, opts.downloaded);
    }
    if (typeof opts.total === 'number' && Number.isFinite(opts.total)) {
      progress.total = Math.max(0, opts.total);
    }
    if (typeof opts.awaitingUserInteraction === 'boolean') {
      progress.awaitingUserInteraction = opts.awaitingUserInteraction;
    }
    if (typeof opts.metric === 'string') progress.metric = opts.metric;
    progress.timestamp = ts;
    entry.progress = progress;
    entry.lastUpdate = ts;
    return entry;
  }

  markCompleted(downloadId) {
    const entry = this.items.get(downloadId);
    if (!entry) return null;
    entry.status = 'completed';
    entry.endTime = Date.now();
    entry.cancelled = false;
    entry.error = null;
    entry.abortController = null;
    entry.promise = null;
    entry.lastUpdate = entry.endTime;
    if (!entry.progress) {
      entry.progress = {
        percentage: 100,
        status: 'Completed',
        speed: '',
        downloaded: entry.progress?.downloaded || entry.videoInfo?.downloaded || 0,
        total: entry.progress?.total || entry.videoInfo?.total || 0,
        timestamp: entry.endTime,
      };
    } else {
      entry.progress.percentage = 100;
      entry.progress.status = entry.progress.status || 'Completed';
      entry.progress.timestamp = entry.endTime;
      if (entry.progress.total != null && entry.progress.downloaded == null) {
        entry.progress.downloaded = entry.progress.total;
      }
    }
    return entry;
  }

  markFailed(downloadId, error) {
    const entry = this.items.get(downloadId);
    if (!entry) return null;
    entry.status = 'failed';
    entry.error = (error !== undefined) ? error : null;
    entry.endTime = Date.now();
    entry.abortController = null;
    entry.promise = null;
    entry.lastUpdate = entry.endTime;
    return entry;
  }

  markCancelled(downloadId, reason) {
    const entry = this.items.get(downloadId);
    if (!entry) return null;
    entry.status = 'cancelled';
    entry.cancelled = true;
    entry.error = (reason !== undefined) ? reason : null;
    entry.endTime = Date.now();
    entry.abortController = null;
    entry.promise = null;
    entry.lastUpdate = entry.endTime;
    return entry;
  }

  attachChromeDownload(downloadId, chromeDownloadId) {
    if (!downloadId || !chromeDownloadId) return;
    const entry = this.items.get(downloadId);
    if (!entry) return;
    if (!entry.chromeDownloadIds) entry.chromeDownloadIds = new Set();
    entry.chromeDownloadIds.add(chromeDownloadId);
    this.chromeToDownloadId.set(chromeDownloadId, downloadId);
  }

  detachChromeDownload(chromeDownloadId) {
    const downloadId = this.chromeToDownloadId.get(chromeDownloadId);
    if (!downloadId) return null;
    const entry = this.items.get(downloadId);
    if (entry && entry.chromeDownloadIds) entry.chromeDownloadIds.delete(chromeDownloadId);
    this.chromeToDownloadId.delete(chromeDownloadId);
    return downloadId;
  }

  // Map a temporary/placeholder id (e.g., from popup priming) to the real download id
  attachAlias(downloadId, aliasId) {
    try {
      if (!downloadId || !aliasId) return;
      this.aliasToDownloadId.set(String(aliasId), String(downloadId));
    } catch (error) {}
  }

  getDownloadIdForAlias(aliasId) {
    try {
      return this.aliasToDownloadId.get(String(aliasId)) || null;
    } catch (error) {
      return null;
    }
  }

  detachAlias(aliasId) {
    try {
      this.aliasToDownloadId.delete(String(aliasId));
    } catch (error) {}
  }

  removeAliasesForDownload(downloadId) {
    try {
      const target = String(downloadId);
      const keep = new Map();
      const iterator = this.aliasToDownloadId.entries();
      let entryItem = iterator.next();
      while (!entryItem.done) {
        const aliasKey = entryItem.value[0];
        const mappedId = entryItem.value[1];
        if (mappedId !== target) keep.set(aliasKey, mappedId);
        entryItem = iterator.next();
      }
      this.aliasToDownloadId = keep;
    } catch (error) {}
  }

  getDownloadIdForChromeId(chromeDownloadId) {
    return this.chromeToDownloadId.get(chromeDownloadId) || null;
  }

  getTrackedChromeDownloadIds() {
    return Array.from(this.chromeToDownloadId.keys());
  }

  getActiveEntries() { return Array.from(this.items.values()).filter(e => e.status === 'downloading'); }
  getActiveCount() { return this.getActiveEntries().length; }
  getQueuedEntries() {
    const queued = [];
    for (const id of this.queueOrder) {
      const entry = this.items.get(id);
      if (entry && entry.status === 'queued') queued.push(entry);
    }
    for (const entry of this.items.values()) {
      if (entry.status === 'queued' && !this.queueOrder.includes(entry.id)) queued.push(entry);
    }
    return queued;
  }

  getAllIds() {
    return Array.from(this.items.keys());
  }

  getAllEntries() {
    return Array.from(this.items.values());
  }

  getActiveDownloadIds() {
    return this.getActiveEntries().map((entry) => entry.id);
  }

  reset() {
    this.items.clear();
    this.queueOrder = [];
    this.chromeToDownloadId.clear();
    this.assetKeyToDownloadId.clear();
    this.reservations.clear();
    this.aliasToDownloadId.clear();
    this.downloadIdCounter = 0;
  }

  getSnapshotEntries() {
    return this.getAllEntries().map((entry) => {
      const progress = entry.progress || {};
      const fallbackTitle = entry.videoInfo?.title || entry.videoInfo?.fileName || entry.videoInfo?.filename || 'Loom Video';
      return {
        id: String(entry.id),
        filename: fallbackTitle,
        status: entry.status || progress.status || 'Queued',
        progress: Number.isFinite(progress.percentage) ? Math.max(0, Math.min(100, progress.percentage)) : 0,
        downloaded: Number.isFinite(progress.downloaded) ? Math.max(0, progress.downloaded) : 0,
        total: Number.isFinite(progress.total) ? Math.max(0, progress.total) : 0,
        speed: progress.speed || '',
        isCompleted: entry.status === 'completed',
        isCancelled: entry.status === 'cancelled',
        awaitingUserInteraction: !!progress.awaitingUserInteraction,
        lastUpdate: entry.lastUpdate || Date.now(),
        queueTimestamp: entry.queueTimestamp || null,
        startTime: entry.startTime || null,
        endTime: entry.endTime || null,
      };
    });
  }
}
