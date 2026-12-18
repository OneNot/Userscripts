// ==UserScript==
// @name         Export Youtube Playlist in plaintext
// @namespace    1N07
// @version      1.0
// @description  Shows a list of the playlist video names/channels/URLs in plaintext to be easily copied
// @author       1N07
// @license      unlicense
// @icon         https://www.google.com/s2/favicons?domain=youtube.com
// @match        https://www.youtube.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// ==/UserScript==

//Disclaimer: This was made with AI, using v0.9.4 of this script as a reference (made without AI)

(() => {
  'use strict';
  const $ = (s, root=document) => root.querySelector(s);
  const $$ = (s, root=document) => [...root.querySelectorAll(s)];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const settings = {
    title: GM_getValue('getVideoTitle', true),
    channel: GM_getValue('getVideoChannel', false),
    url: GM_getValue('getVideoURL', false),
    separator: GM_getValue('videoListSeperator', ' ; ')
  };
  let menuId=null, route='', panel=null, busy=false, cancelled=false, playlistMenuRequested=false;
  const isPlaylist = () => location.pathname === '/playlist' && new URLSearchParams(location.search).has('list');
  const clean = x => (x || '').replace(/\s+/g, ' ').trim();
  GM_addStyle(`
    #ytep-menu-item { display:flex;align-items:center;min-height:40px;padding:0 16px;gap:14px;
      cursor:pointer;color:var(--yt-spec-text-primary,#eee);font:14px Roboto,Arial,sans-serif; }
    #ytep-menu-item:hover { background:var(--yt-spec-badge-chip-background,rgba(128,128,128,.2)); }
    #ytep-panel { position:fixed;z-index:2147483647;top:50%;left:50%;transform:translate(-50%,-50%);
      width:min(900px,94vw);height:auto;max-height:94vh;box-sizing:border-box;overflow-y:auto;
      background:#292929;color:#eee;border:1px solid #666;border-radius:9px;padding:16px;
      box-shadow:0 8px 40px #0009;font:14px Arial,sans-serif; }
    #ytep-panel * {box-sizing:border-box}
    #ytep-panel header {display:flex;justify-content:space-between;align-items:center;gap:12px}
    #ytep-panel h2 {font-size:20px;margin:0 0 12px}
    #ytep-panel label {display:inline-flex;align-items:center;gap:5px;margin:8px 14px 8px 0}
    #ytep-panel input[type=text] {width:70px;background:#171717;color:white;border:1px solid #777;padding:5px}
    #ytep-panel button {cursor:pointer;background:#444;color:white;border:1px solid #777;border-radius:5px;padding:7px 12px;margin:5px 5px 5px 0}
    #ytep-panel textarea {display:block;width:100%;height:clamp(110px,26vh,260px);min-height:90px;
      background:#171717;color:#eee;border:1px solid #666;border-radius:5px;padding:10px;font:13px/1.5 monospace;resize:vertical}
    #ytep-status {min-height:44px;display:flex;align-items:center;gap:9px;white-space:pre-wrap;
      background:#202a35;border:1px solid #40566a;border-radius:8px;padding:10px 14px;
      color:#d8eafa;font-weight:500;line-height:1.4;margin:10px 0}
    #ytep-status[data-state="loading"] {background:#263243;border-color:#4a75ad;color:#c9e1ff}
    #ytep-status[data-state="success"] {background:#1e342b;border-color:#397a58;color:#bff2d2}
    #ytep-status[data-state="warning"] {background:#392e1c;border-color:#96703c;color:#ffe2aa}
    #ytep-status[data-state="error"] {background:#422525;border-color:#aa5050;color:#ffd1d1}
    #ytep-panel details {margin-top:12px;border:1px solid #555;border-radius:8px;background:#242424;overflow:hidden}
    #ytep-panel summary {cursor:pointer;list-style:revert;padding:12px 14px;font-weight:600;color:#e7e7e7}
    #ytep-panel summary:hover {background:#343434}
    #ytep-report {margin:0!important;border-radius:0!important;max-height:min(30vh,260px);overflow:auto;
      line-height:1.5;border-top:1px solid #555;font:12px/1.5 Consolas,monospace}
    #ytep-panel button:disabled {opacity:.45;cursor:default}
    #ytep-panel button:focus-visible,#ytep-panel summary:focus-visible {outline:2px solid #86b7ff;outline-offset:2px}
    @media(max-height:520px) {#ytep-panel textarea {height:100px}#ytep-panel {max-height:96vh;padding:10px}}

  `);
  function videoId(href) {
    if (!href) return null;
    try {
      const u = new URL(href, location.origin);
      if (u.pathname === '/watch') return u.searchParams.get('v');
      if (/^\/(shorts|live)\//.test(u.pathname)) return u.pathname.split('/')[2];
    } catch (_) {}
    return null;
  }
  function rows() {
    const root = $('ytd-playlist-video-list-renderer') || $('ytd-browse[page-subtype="playlist"]') || document;
    return $$('ytd-playlist-video-renderer, yt-lockup-view-model', root)
      .filter(x => x.closest('ytd-playlist-video-list-renderer, ytd-browse[page-subtype="playlist"]'));
  }
  function extract(row) {
    const links = $$('a[href]', row);
    const link = links.find(a => videoId(a.getAttribute('href')) &&
      (a.matches('#video-title, .yt-lockup-metadata-view-model__title, a[title]') ||
       a.closest('.yt-lockup-metadata-view-model__title'))) ||
      links.find(a => videoId(a.getAttribute('href')));
    const id = videoId(link?.getAttribute('href'));
    if (!id) return null;
    // Only use title metadata, never the thumbnail link (its text is often duration).
    const titleCandidates = [
      ...$$('h3.ytLockupMetadataViewModelHeadingReset[title], a.ytLockupMetadataViewModelTitle, yt-lockup-metadata-view-model .yt-lockup-metadata-view-model__heading-reset[title], yt-lockup-metadata-view-model .yt-lockup-metadata-view-model__heading-reset, a#video-title, a.yt-lockup-metadata-view-model__title, .yt-lockup-metadata-view-model__title, .yt-lockup-metadata-view-model__title-container, [class*="lockup-metadata-view-model__title"]', row)
    ].filter(node => !node.closest('ytd-thumbnail, .ytLockupViewModelContentImage'));
    let title = '';
    for (const node of titleCandidates) {
      const candidate = clean(node.getAttribute('title') || node.querySelector('[title]')?.getAttribute('title') || node.textContent);
      if (candidate && !/^(?:\d+:)?\d{1,2}:\d{2}$/.test(candidate)) {
        title = candidate;
        break;
      }
    }
    const c = $('#channel-name a, #channel-name yt-formatted-string, .yt-content-metadata-view-model__metadata-row a[href^="/@"], .yt-content-metadata-view-model__metadata-row a[href^="/channel/"], .yt-lockup-metadata-view-model__metadata a[href^="/@"], .yt-lockup-metadata-view-model__metadata a[href^="/channel/"]', row);
    const channel = clean(c?.textContent || $('.ytContentMetadataViewModelMetadataRow a[href^="/@"], .ytContentMetadataViewModelMetadataRow a[href^="/channel/"], .yt-content-metadata-view-model__metadata-row a, .yt-lockup-metadata-view-model__metadata a', row)?.textContent);
    return {id, title, channel, url:`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`};
  }
  function make(tag, props={}, parent) {
    const el = document.createElement(tag);
    for (const [k,v] of Object.entries(props)) k === 'text' ? el.textContent=v : el[k]=v;
    parent?.appendChild(el); return el;
  }
  function closePanel() {cancelled=true;panel?.remove();panel=null;}
  function openPanel() {
    if (!isPlaylist()) return;
    if (panel) {panel.focus();return;}
    cancelled=false;
    panel=make('section',{id:'ytep-panel',tabIndex:-1},document.body);
    const head=make('header',{},panel);
    make('h2',{text:'Playlist in plain text'},head);
    make('button',{text:'Close',onclick:closePanel},head);
    const options=make('div',{},panel);
    for (const [key,label,storage] of [
      ['title','Get titles','getVideoTitle'],['channel','Get channel names','getVideoChannel'],['url','Get URLs','getVideoURL']]) {
      const wrap=make('label',{},options);
      const cb=make('input',{type:'checkbox',checked:settings[key]},wrap);
      cb.addEventListener('change',()=>{settings[key]=cb.checked;GM_setValue(storage,cb.checked);});
      make('span',{text:label},wrap);
    }
    const sepWrap=make('label',{},options);
    const sep=make('input',{type:'text',value:settings.separator},sepWrap);
    make('span',{text:'Name/Author/URL separator'},sepWrap);
    sep.addEventListener('input',()=>{settings.separator=sep.value;GM_setValue('videoListSeperator',sep.value);});
    const actions=make('div',{},panel);
    const get=make('button',{text:'Get list'},actions);
    const stop=make('button',{text:'Cancel loading',disabled:true},actions);
    const copy=make('button',{text:'Copy to clipboard'},actions);
    const status=make('p',{id:'ytep-status',text:'Ready.'},panel);
    status.setAttribute('aria-live','polite');
    const output=make('textarea',{readOnly:true,spellcheck:false},panel);
    const diagnostics=make('details',{},panel);
    diagnostics.hidden=true;
    make('summary',{text:'Missing / skipped video diagnostics (expand)'},diagnostics);
    const report=make('pre',{id:'ytep-report'},diagnostics);
    report.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;background:#171717;padding:10px;border-radius:5px;';
    report.textContent='Run Get list to see diagnostics.';
    const say=(s,state='info')=>{
      if(panel?.isConnected){status.textContent=s;status.dataset.state=state;}
    };
    stop.addEventListener('click',()=>{cancelled=true;say('Stopping export and preparing partial results...', 'warning');});
    copy.addEventListener('click',()=>{
      if(!output.value){say('Nothing to copy. Generate the list first.','warning');return;}
      try {
        GM_setClipboard(output.value,'text');
        copy.textContent='Copied!';
        setTimeout(()=>{if(copy.isConnected)copy.textContent='Copy to clipboard';},1800);
      } catch(error) {
        say(`Could not copy to clipboard: ${error.message}`,'error');
      }
    });
    get.addEventListener('click',async()=>{
      if(busy)return;
      if(!settings.title&&!settings.channel&&!settings.url){say('Select at least one field before exporting.', 'warning');return;}
      busy=true;cancelled=false;get.disabled=true;stop.disabled=false;
      const start=location.href,scroll=window.scrollY,found=new Map();
      let stable=0,last=-1,lastRows=-1,lastHeight=-1,passes=0;
      const skipped=new Map(), observedPositions=new Map(), duplicateIds=new Map();
      const getPosition=row=>{
        const node=$('#index, .yt-content-metadata-view-model__metadata-row',row);
        const raw=clean(node?.textContent);
        return /^\d{1,6}$/.test(raw)?Number(raw):null;
      };
      const collect=()=>{
        for(const row of rows()){
          const item=extract(row);
          const pos=getPosition(row);
          if(!item){
            const description=clean(row.textContent).slice(0,180) || '[no visible text]';
            skipped.set(pos ?? description, `Position ${pos ?? '?'}: ${description} (no usable video URL/ID)`);
            continue;
          }
          if(pos!==null){
            observedPositions.set(pos,item.id);
            skipped.delete(pos);
          }
          const old=found.get(item.id);
          if(!old)found.set(item.id,item);
          else {if(!old.title)old.title=item.title;if(!old.channel)old.channel=item.channel;}
          if(pos!==null){
            const positions=duplicateIds.get(item.id)||new Set();
            positions.add(pos);duplicateIds.set(item.id,positions);
          }
        }
      };
      // Read the advertised count before scrolling so a fully loaded playlist returns immediately.
      const readExpected=()=>{
        const header=$('ytd-playlist-header-renderer, yt-page-header-view-model, ytd-browse[page-subtype="playlist"] #header');
        const text=clean(header?.textContent);
        const match=text.match(/(?:^|\D)(\d[\d, .]*)\s+(?:videos?|videota|vidéos)(?:\b|$)/i);
        return match?Number(match[1].replace(/\D/g,'')):null;
      };
      const expectedAtStart=readExpected();
      try {
        collect();
        if(expectedAtStart!==null && expectedAtStart>0 && found.size>=expectedAtStart){
          say(`All ${found.size} videos already loaded. Preparing export...`,'success');
        }
        for(;passes<250 && !(expectedAtStart>0 && found.size>=expectedAtStart);passes++){
          if(cancelled||location.href!==start)break;
          collect();
          rows().at(-1)?.scrollIntoView({block:'end'});
          window.scrollTo(0,document.documentElement.scrollHeight);
          await sleep(650);collect();
          const count=found.size;
          if(expectedAtStart>0 && count>=expectedAtStart)break;
          say(`Loading playlist  |  ${count} unique videos collected so far...`, 'loading');
          // A continuation element can remain mounted even when nothing more loads.
          // Check actual progress instead of waiting for that element to disappear.
          const rowCount=rows().length;
          const height=document.documentElement.scrollHeight;
          if(count===last && rowCount===lastRows && height===lastHeight)stable++;
          else stable=0;
          last=count;lastRows=rowCount;lastHeight=height;
          if(stable>=4)break;
        }
        const incomplete=cancelled||location.href!==start||passes>=250;
        const lines=[...found.values()].map(x=>[
          settings.title?x.title:null,settings.channel?x.channel:null,settings.url?x.url:null
        ].filter(x=>x!==null).join(settings.separator));
        if(panel?.isConnected){
          output.value=lines.join('\n')+(lines.length?'\n':'');
          const duplicates=[...duplicateIds.entries()].filter(([,positions])=>positions.size>1);
          const untitled=[...found.values()].filter(x=>!x.title);
          const detectedText=clean($('#stats, ytd-playlist-header-renderer #stats, yt-content-metadata-view-model',document)?.textContent);
          const detected=detectedText.match(/(?:^|\D)(\d[\d, .]*)\s+(?:videos?|videota|videota|vidéos)(?:\b|$)/i);
          const automatic=detected?Number(detected[1].replace(/[^\d]/g,'')):null;
          const expected=expectedAtStart>0?expectedAtStart:(automatic>0?automatic:null);
          const missing=expected===null?null:Math.max(0,expected-found.size);
          // Read YouTube's own unavailable-video notice, not our export dialog.
          const notices=$$('yt-formatted-string, yt-attributed-string, span, div')
            .filter(el=>!el.closest('#ytep-panel') && el.children.length===0)
            .map(el=>clean(el.textContent))
            .filter(text=>text.length>0 && text.length<180);
          const hiddenNotice=notices.find(text=>
            /\b\d+\s+unavailable\s+videos?\s+(?:is|are)\s+hidden\b/i.test(text) ||
            /\b\d+\s+hidden\s+unavailable\s+videos?\b/i.test(text));
          const hiddenCount=hiddenNotice?Number(hiddenNotice.match(/\d+/)?.[0]):null;
          const positionGaps=[];
          if(observedPositions.size){
            const max=Math.max(...observedPositions.keys());
            for(let i=1;i<=Math.min(max,100000);i++)if(!observedPositions.has(i))positionGaps.push(i);
          }
          const details=[
            `Exported: ${found.size} unique video IDs.`,
            `Playlist total: ${expected===null?'not detected automatically':expected+' (detected from page)'}.`,
            missing===null?'Difference: unknown.':`Difference: ${missing} more playlist entries than exported unique IDs.`,
            hiddenNotice?`YouTube reports: ${hiddenNotice}`:'YouTube unavailable-video notice: not detected.',
            `Videos without readable titles: ${untitled.length}.`,
            ...untitled.slice(0,30).map(x=>`Title unavailable in page metadata: ${x.url}`),
            `Rows without usable video URLs observed: ${skipped.size}.`,
            ...[...skipped.values()].slice(0,40),
            skipped.size>40?`...and ${skipped.size-40} more skipped rows.`:'',
            `Repeated video IDs at distinct visible positions: ${duplicates.length}.`,
            ...duplicates.slice(0,20).map(([id,positions])=>`${id}: positions ${[...positions].sort((a,b)=>a-b).join(', ')}`),
            positionGaps.length?`Unobserved numbered positions (up to ${Math.max(...observedPositions.keys())}): ${positionGaps.slice(0,80).join(', ')}${positionGaps.length>80?' ...':''}`:'No numbered position gaps detected (or position numbers unavailable).',
            incomplete?'Loading stopped early; some rows may not have been visited.':'',
            hiddenCount!==null?`YouTube confirms ${hiddenCount} hidden unavailable video(s). These may account for part of the count difference.`:'',
            'Note: A count difference alone cannot identify every missing video. Duplicate playlist occurrences or rows not loaded may also contribute.'
          ];
          report.textContent=details.filter(Boolean).join('\n');
          const hasIssues=(missing!==null&&missing>0)||skipped.size>0||duplicates.length>0||
            positionGaps.length>0||incomplete||(hiddenCount!==null&&hiddenCount>0)||untitled.length>0;
          diagnostics.hidden=!hasIssues;
          diagnostics.open=false;
          const summary=`Export complete: ${found.size} unique videos. `+
            (missing>0?`${missing} playlist entries not accounted for. Expand diagnostics for details.`:
             missing===null?'Playlist total not verified.':'Count matches the expected total.')+
            (hiddenCount!==null?` YouTube reports ${hiddenCount} hidden unavailable video(s).`:'')+
            (incomplete?' Loading was interrupted or reached the safety limit.':'');
          say(summary,hasIssues?'warning':'success');
        }
      }catch(e){say(`Export failed: ${e.message}`, 'error');console.error('[Playlist export]',e);}
      finally{busy=false;if(panel?.isConnected){get.disabled=false;stop.disabled=true;}if(location.href===start)window.scrollTo(0,scroll);}
    });
    panel.focus();
  }
  // Only respond to the playlist-level three-dot button, never a video's own menu.
  document.addEventListener('click',event=>{
    if(!isPlaylist())return;
    const button=event.target.closest('button, yt-icon-button, ytd-menu-renderer, yt-button-shape');
    if(!button)return;
    const header=button.closest('ytd-playlist-header-renderer, yt-page-header-view-model, ytd-browse[page-subtype="playlist"] #header');
    if(!header)return;
    const label=clean(button.getAttribute('aria-label')||button.querySelector('[aria-label]')?.getAttribute('aria-label')).toLowerCase();
    const isMenu=button.matches('ytd-menu-renderer, yt-icon-button') || /more|action|menu|lisää|valikko/.test(label) ||
      !!button.closest('ytd-menu-renderer');
    if(isMenu){playlistMenuRequested=true;setTimeout(injectMenu,0);setTimeout(()=>{playlistMenuRequested=false;},1500);}
  },true);
  function injectMenu(){
    if(!isPlaylist()||!playlistMenuRequested)return;
    const popup=$('ytd-popup-container tp-yt-iron-dropdown:not([aria-hidden="true"])') ||
      $('tp-yt-iron-dropdown.ytd-popup-container');
    if(!popup || popup.getAttribute('aria-hidden')==='true')return;
    const list=$('.yt-list-view-model-wiz[role="menu"], tp-yt-paper-listbox[role="listbox"], yt-sheet-view-model [role="menu"]',popup);
    if(!list||$('#ytep-menu-item',list))return;
    const item=make('div',{id:'ytep-menu-item',role:'menuitem',tabIndex:0,text:'Export Playlist'},list);
    const activate=e=>{
      if(e.type==='keydown'&&!['Enter',' '].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      playlistMenuRequested=false;
      document.body.click();
      openPanel();
    };
    item.addEventListener('click',activate);
    item.addEventListener('keydown',activate);
  }
  new MutationObserver(()=>{if(playlistMenuRequested)injectMenu();}).observe(document.documentElement,{childList:true,subtree:true});
  function updateRoute(){
    const next=location.pathname+location.search;
    if(next===route)return;
    route=next;playlistMenuRequested=false;
    if(menuId!==null){GM_unregisterMenuCommand(menuId);menuId=null;}
    if(isPlaylist())menuId=GM_registerMenuCommand('Export Playlist',openPanel);
    else if(panel)closePanel();
  }
  document.addEventListener('yt-navigate-finish',updateRoute);
  window.addEventListener('popstate',updateRoute);
  updateRoute();setInterval(updateRoute,1000);
})();
