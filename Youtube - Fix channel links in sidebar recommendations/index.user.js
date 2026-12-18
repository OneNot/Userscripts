// ==UserScript==
// @name         Youtube - Fix channel links in sidebar recommendations
// @namespace    1N07
// @version      2.0
// @description  Fixes the channel links for the "Up next" and recommended videos below it on youtube.
// @author       1N07
// @license      Unlicense
// @icon         https://www.google.com/s2/favicons?domain=youtube.com
// @match        https://www.youtube.com/*
// @run-at       document-start
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @sandbox      raw
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const DEBUG = false;
  const MODE_KEY = 'ytcl-channel-link-mode';
  let videosMode = GM_getValue(MODE_KEY, 'channel') === 'videos';
  const log = (...args) => DEBUG && console.debug('[YT channel links]', ...args);
  const channelByVideo = new Map();
  const pendingOembed = new Map();
  const failedOembed = new Set();
  const MAX_CACHE = 2500;
  const CARD_SELECTOR = '#secondary yt-lockup-view-model, #related yt-lockup-view-model, #secondary ytd-compact-video-renderer, #related ytd-compact-video-renderer';
  const CHANNEL_TEXT_SELECTOR = [
    '.ytContentMetadataViewModelMetadataRow > span',
    '.yt-content-metadata-view-model__metadata-row > span',
    '.ytLockupMetadataViewModelMetadata a',
    'ytd-channel-name #text',
    '#byline-container'
  ].join(',');
  let scanScheduled = false;
  let observer;

  function validChannelUrl(value) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value, location.origin);
      if (url.hostname !== 'www.youtube.com' && url.hostname !== 'youtube.com') return null;
      if (!/^\/(?:@[^/?#]+|channel\/UC[\w-]+|c\/[^/?#]+|user\/[^/?#]+)\/?$/.test(url.pathname)) return null;
      return url.pathname + url.search;
    } catch { return null; }
  }

  function remember(videoId, url) {
    const clean = validChannelUrl(url);
    if (!/^[\w-]{11}$/.test(videoId || '') || !clean) return;
    if (channelByVideo.size >= MAX_CACHE) channelByVideo.delete(channelByVideo.keys().next().value);
    channelByVideo.set(videoId, clean);
  }

  // Prefer the explicit creator command used by newer lockup cards.
  function channelFromLockup(lockup) {
    const metadata = lockup?.metadata?.lockupMetadataViewModel;
    const avatar = metadata?.image?.decoratedAvatarViewModel;
    const explicit = avatar?.rendererContext?.commandContext?.onTap?.innertubeCommand
      ?.commandMetadata?.webCommandMetadata?.url;
    const direct = validChannelUrl(explicit);
    if (direct) return direct;

    // Newer variants can put the creator endpoint in a different subtree.
    // Only inspect metadata, never the video thumbnail/title command.
    const seen = new WeakSet();
    function walk(node, depth = 0) {
      if (!node || typeof node !== 'object' || depth > 16 || seen.has(node)) return null;
      seen.add(node);
      const cmd = node.commandMetadata?.webCommandMetadata?.url;
      const url = validChannelUrl(cmd) || validChannelUrl(node.canonicalBaseUrl);
      if (url) return url;
      for (const [key, child] of Object.entries(node)) {
        if (key === 'thumbnail' || key === 'thumbnails') continue;
        const found = walk(child, depth + 1);
        if (found) return found;
      }
      return null;
    }
    return walk(metadata);
  }

  function ingest(data) {
    if (!data || typeof data !== 'object') return;
    const seen = new WeakSet();
    let added = 0;
    function walk(node, depth = 0) {
      if (!node || typeof node !== 'object' || depth > 65 || seen.has(node)) return;
      seen.add(node);
      if (node.lockupViewModel?.contentId) {
        const card = node.lockupViewModel;
        const url = channelFromLockup(card);
        if (url) { remember(card.contentId, url); added++; }
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'videoRenderer' || key === 'compactVideoRenderer') {
          const id = value?.videoId;
          const runs = value?.shortBylineText?.runs || value?.longBylineText?.runs;
          const url = runs?.[0]?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url;
          if (id && validChannelUrl(url)) { remember(id, url); added++; }
        }
        if (value && typeof value === 'object') walk(value, depth + 1);
      }
    }
    walk(data);
    if (added) { log('Mapped channel links:', added); scheduleScan(); }
  }

  // The page's own fetch responses contain /youtubei/v1/next and continuation data.
  // Request page context (@sandbox raw) so wrapping fetch is effective.
  const nativeFetch = window.fetch;
  window.fetch = function (...args) {
    const promise = nativeFetch.apply(this, args);
    try {
      const input = args[0];
      const url = typeof input === 'string' ? input : input?.url;
      if (url && /\/youtubei\/v1\/(?:next|browse)(?:[?#]|$)/.test(url)) {
        promise.then(response => {
          if (response.ok) response.clone().json().then(ingest).catch(() => {});
        }).catch(() => {});
      }
    } catch (error) { log('fetch wrapper:', error); }
    return promise;
  };

  // Some YouTube builds use XHR instead of fetch.
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__ytclRelevant = typeof url === 'string' && /\/youtubei\/v1\/(?:next|browse)(?:[?#]|$)/.test(url);
    return xhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__ytclRelevant) this.addEventListener('load', () => {
      try {
        if (this.responseType === 'json') ingest(this.response);
        else if (!this.responseType || this.responseType === 'text') ingest(JSON.parse(this.responseText));
      } catch { /* Non-JSON response. */ }
    }, { once: true });
    return xhrSend.apply(this, args);
  };

  function videoIdFor(card) {
    const classId = [...(card.querySelector('.ytLockupViewModelHost')?.classList || [])]
      .find(c => c.startsWith('content-id-'))?.slice('content-id-'.length);
    if (/^[\w-]{11}$/.test(classId || '')) return classId;
    const link = card.querySelector('a.ytLockupViewModelContentImage[href], a.ytLockupMetadataViewModelTitle[href], a#thumbnail[href], a[href*="/watch?v="]');
    try {
      const url = new URL(link?.getAttribute('href') || '', location.origin);
      const id = url.searchParams.get('v') || (url.pathname.startsWith('/shorts/') ? url.pathname.split('/')[2] : null);
      return /^[\w-]{11}$/.test(id || '') ? id : null;
    } catch { return null; }
  }

  function channelTextFor(card) {
    // Existing native links should be left alone.
    const rows = card.querySelectorAll(CHANNEL_TEXT_SELECTOR);
    for (const el of rows) {
      if (el.closest('a')) continue;
      if (el.querySelector('a')) continue;
      if (!el.textContent?.trim()) continue;
      if (el.matches('.ytContentMetadataViewModelMetadataRow > span, .yt-content-metadata-view-model__metadata-row > span')) {
        // In current lockups the first metadata row is the creator row.
        const row = el.parentElement;
        if (row?.parentElement?.querySelector('.ytContentMetadataViewModelMetadataRow, .yt-content-metadata-view-model__metadata-row') !== row) continue;
      }
      return el;
    }
    return null;
  }

  function applyLink(card) {
    const id = videoIdFor(card);
    if (!id) return;
    const existing = card.querySelector('.ytcl-channel-link');
    const target = existing?.parentElement || channelTextFor(card);
    if (!target) return;
    const url = channelByVideo.get(id) || validChannelUrl(card.querySelector('a[href^="/@"], a[href^="/channel/"]')?.getAttribute('href'));
    if (!url) return;
    const destination = videosMode ? url.split('?')[0].replace(/\/$/, '') + '/videos' : url;
    if (target.dataset.ytclHref === destination) return;
    let anchor = target.querySelector(':scope > a.ytcl-channel-link');
    if (!anchor) {
      anchor = document.createElement('a');
      anchor.className = 'ytcl-channel-link';
      // Preserve YouTube's text nodes and styling by moving the existing content.
      while (target.firstChild) anchor.appendChild(target.firstChild);
      target.appendChild(anchor);
    }
    anchor.href = destination;
    if (!anchor.dataset.ytclClickBound) {
      anchor.dataset.ytclClickBound = '1';
      anchor.addEventListener('click', e => e.stopPropagation());
    }
    target.dataset.ytclHref = destination;
  }

  // Fallback: YouTube's public oEmbed metadata exposes author_url for public videos.
  // Only request it on hover/focus, never for every recommendation.
  async function resolveOembed(id) {
    if (channelByVideo.has(id) || failedOembed.has(id)) return;
    if (pendingOembed.has(id)) return pendingOembed.get(id);
    const job = (async () => {
      try {
        const url = '/oembed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id) + '&format=json';
        const response = await nativeFetch.call(window, url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error('oEmbed HTTP ' + response.status);
        const data = await response.json();
        if (!validChannelUrl(data.author_url)) throw new Error('Missing author_url');
        remember(id, data.author_url);
        scheduleScan();
      } catch (error) { failedOembed.add(id); log('oEmbed unavailable for', id, error); }
      finally { pendingOembed.delete(id); }
    })();
    pendingOembed.set(id, job);
    return job;
  }

  function scan() {
    scanScheduled = false;
    if (location.pathname !== '/watch') return;
    document.querySelectorAll(CARD_SELECTOR).forEach(applyLink);
  }
  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(scan);
  }
  function refreshInitialData() {
    ingest(window.ytInitialData);
    scheduleScan();
  }
  let modeMenuId;
  function RegisterGMMenuVideoOption() {
    if (modeMenuId != null && typeof GM_unregisterMenuCommand === 'function') GM_unregisterMenuCommand(modeMenuId);
    if (typeof GM_registerMenuCommand !== 'function') return;
    modeMenuId = GM_registerMenuCommand('Toggle channel tab to open (current: ' +
      (videosMode ? 'Videos' : 'Channel') + ')', () => {
      videosMode = !videosMode;
      GM_setValue(MODE_KEY, videosMode ? 'videos' : 'channel');
      // Update existing links immediately, without requiring a reload.
      document.querySelectorAll('.ytcl-channel-link').forEach(link => {
        const card = link.closest('yt-lockup-view-model, ytd-compact-video-renderer');
        if (card) applyLink(card);
      });
      RegisterGMMenuVideoOption();
      console.info('[YT channel links] Destination:', videosMode ? 'Videos' : 'Channel');
    }, { id: 'ytcl-mode-toggle' });
  }

  RegisterGMMenuVideoOption();

  function start() {
    if (observer) return;
    const style = document.createElement('style');
    style.textContent = '.ytcl-channel-link{color:inherit;text-decoration:none;cursor:pointer}.ytcl-channel-link:hover{text-decoration:underline}';
    document.head.appendChild(style);
    observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('yt-navigate-finish', () => { refreshInitialData(); setTimeout(refreshInitialData, 400); });
    document.addEventListener('yt-page-data-updated', refreshInitialData);
    document.addEventListener('pointerover', event => {
      const card = event.target.closest?.(CARD_SELECTOR);
      if (!card) return;
      const target = channelTextFor(card);
      if (!target || !(target === event.target || target.contains(event.target))) return;
      const id = videoIdFor(card);
      if (id && !channelByVideo.has(id)) void resolveOembed(id);
    }, true);
    document.addEventListener('focusin', event => {
      const card = event.target.closest?.(CARD_SELECTOR);
      if (!card) return;
      const id = videoIdFor(card);
      if (id && !channelByVideo.has(id)) void resolveOembed(id);
    }, true);
    refreshInitialData();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
