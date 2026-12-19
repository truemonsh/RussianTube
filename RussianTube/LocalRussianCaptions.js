(() => {
    'use strict';
    if (location.protocol !== 'https:' ||
        !['youtube.com', 'm.youtube.com', 'www.youtube.com'].includes(location.hostname)) return;
    const watchID = () => {
        const short = location.pathname.match(/^\/shorts\/([\w-]{11})\/?$/);
        const id = short?.[1] || (location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null);
        return /^[\w-]{11}$/.test(id || '') ? id : null;
    };
    const normalize = s => (s || '').replace(/[\s\u200e\u200f]+/g, ' ').trim();
    const label = e => normalize(e.innerText || e.getAttribute('aria-label') || e.textContent);
    const painted = e => e && e.getClientRects().length > 0 &&
        getComputedStyle(e).visibility !== 'hidden';
    const visible = e => painted(e) && !e.closest('[aria-hidden="true"]');
    const russian = s => /^(?:Russian|Русский(?: язык)?|Rosyjski)(?:\s*\([^)]*\))?$/i.test(s);
    const captionMenu = s => /^(?:Subtitles\/CC|Subtitles|(?:Closed )?Captions|Субтитры|Napisy)(?:\s|$|\()/i.test(s);
    const mobileSetting = s => /^(?:Settings|Настройки|Ustawienia)$/i.test(s);
    const buttonSelector = 'button,[role="button"]';
    const shortsCCSelector = '.ytp-subtitles-button,button[aria-pressed][aria-label],[role="button"][aria-pressed][aria-label]';
    const shortsOverflowSelector = '.ytp-overflow-button';
    const isToggleOff = e => (e?.getAttribute('aria-pressed') ?? e?.getAttribute('aria-checked')) === 'false';
    const isToggleOn = e => (e?.getAttribute('aria-pressed') ?? e?.getAttribute('aria-checked')) === 'true';
    const rowsSelector = '.ytp-menuitem,[role="menuitem"],[role="menuitemradio"],' +
        'ytm-menu-popup-renderer button,ytm-menu-item button,ytm-menu-item[role="button"]';
    const MAX_LAG_MS = 4000;
    const CUE_POLL_MS = 120;
    const DISPLAY_MS = 3400;
    const MIN_REPLACE_MS = 600;
    const MAX_HELD_FRAMES = 8;
    const isShorts = () => location.pathname.startsWith('/shorts/');
    let job = null, enabled = false, scope = null, serial = 0, generation = 0;
    let overlay = null, overlayUntil = 0, overlayMediaUntil = null;
    let lastShown = 0, lastText = '', lastPaint = -Infinity;
    let previousSource = null, lastShortCard = null, fallbackSeen = null;
    let blockedReuse = null, carryCue = null;
    const heldFrames = [];
    const pending = new Map();
    const makeShortTrace = () => {
        let enabled=false, trace, consent, generation=0;
        const textEnum = (value,listed) => listed.includes(value) ? value : 'none';
        const bounded = (x,limit=999999) => Number.isFinite(x) ? Math.min(limit,Math.max(0,Math.round(x))) : 0;
        const fresh = () => ({stage:'start',source:'none',selection:'none',playback:'none',
             cards:0, videos:0, frames:0, eligible:0, visiblePercent:0, captured:0, queued:0, painted:0, rejected:0, recoveries:0});
        return {
            set(value, token = '') {
                if (typeof value !== 'boolean' || (enabled===value && consent===token)) return;
                enabled=value;
                consent=token;
                generation++;
                trace=value ? fresh() : null;
            },
            stage(stage,source) {
                if (!enabled) return;
                trace.stage=textEnum(stage,['route','no-player','player-busy','awaiting-route','source','no-source']);
                trace.source=textEnum(source,['player','card','portal','textTrack']);
            },
            candidates(cards,eligible) {
                if (!enabled) return;
                trace.cards=bounded(cards,999);
                trace.eligible=bounded(eligible,999);
            },
            select(choice) {
                if (!enabled) return;
                trace.videos=bounded(document.querySelectorAll('video').length,999);
                trace.frames=bounded(document.querySelectorAll('iframe[src]').length,999);
                trace.selection=textEnum(choice?.selection,['card','mobile-host','visible-video','same-origin-frame']);
                const video=choice?.video;
                trace.playback=!video?'none':video.ended?'ended':video.seeking?'seeking':
                    (video.readyState||0)<2?'loading':video.paused?'paused':'playing';
                const r=(choice?.frame || video)?.getBoundingClientRect?.();
                const clipped=r?Math.max(0,Math.min(window.innerWidth,r.right)-Math.max(0,r.left))*
                    Math.max(0,Math.min(window.innerHeight,r.bottom)-Math.max(0,r.top)):0;
                trace.visiblePercent=r&&r.width>0&&r.height>0 ? bounded(clipped/(r.width*r.height)*100,100) : 0;
            },
            bump(field) {
                if (!enabled || !['captured','queued','painted','rejected','recoveries'].includes(field)) return;
                trace[field]=bounded(trace[field]+1);
            },
            snapshot() { return enabled ? {...trace} : null; },
            stamp() { return enabled ? epoch()+':'+generation : null; }
        };
    };
    const shortTrace=makeShortTrace();
    const masked = new Map();
    let lastSentAt = -Infinity;
    const page = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
    const epoch = () => page + ':' + generation;
    const send = payload => window.webkit?.messageHandlers?.localRussianCue?.postMessage(payload);
    const updateMask = (lines = []) => {
        const wanted = new Set(lines.map(line => line.closest('.caption-window') || line));
        for (const [node, {value, priority}] of masked) {
            if (wanted.has(node)) continue;
            if (value) node.style.setProperty('opacity', value, priority);
            else node.style.removeProperty('opacity');
            masked.delete(node);
        }
        for (const node of wanted) {
            if (!node.style?.setProperty || masked.has(node)) continue;
            masked.set(node, {value: node.style.getPropertyValue('opacity'),
                priority: node.style.getPropertyPriority('opacity')});
            node.style.setProperty('opacity', '0', 'important');
        }
    };
    const clear = () => {
        updateMask();
        overlay?.remove();
        overlay = null;
        overlayUntil = 0;
        overlayMediaUntil = null;
    };
    const reset = () => {
        if (scope) send({kind: 'reset', epoch: epoch()});
        scope = null;
        lastPaint = -Infinity;
        heldFrames.length = 0;
        generation++;
        pending.clear();
        lastSentAt = -Infinity;
        lastText = '';
        clear();
    };
    const shortsRoot = 'ytd-reel-video-renderer,ytd-reel-video-renderer-cow,ytm-reel-video-renderer,ytm-shorts-player-renderer,ytm-shorts-video-renderer';
    const shortsFeedHost = 'ytm-shorts-player,ytm-shorts,ytd-shorts';
    const shortsPlayerRoot = '#shorts-player,#movie_player,.html5-video-player,ytm-player';
    let shortStatus = {stage:'route',source:'none',explicit:false};
    let shortStatusKey = '', shortStatusAt = -Infinity;
    const setShortStatus = (stage, source = 'none', explicit = false) => {
        shortStatus = {stage,source,explicit};
        shortTrace.stage(stage,source);
        const now = Date.now(), key = [watchID(),stage,source,explicit].join(':');
        // One small allowlisted event on a stable change, with a slow heartbeat in case WKWebView
        // updates its URL after a SPA swipe. Never put caption text, URL or media IDs on this event.
        const same = key === shortStatusKey;
        if (now-shortStatusAt < (same ? 1800 : 240)) return;
        shortStatusKey = key;
        shortStatusAt = now;
        send({kind:'shortStatus',stage,source,matched:explicit?'yes':'no'});
    };
    const routeCardID = card => card.getAttribute('video-id') || card.getAttribute('data-video-id') || '';
    const withinVideo = (node, video) => {
        if (!node.getBoundingClientRect || !video.getBoundingClientRect) return false;
        const a = node.getBoundingClientRect(), b = video.getBoundingClientRect();
        // Full visibility of the cue inside the active video. Exclude off-screen preloaded reels.
        return a.width > 0 && a.height > 0 && a.left >= Math.max(0,b.left)-4 &&
            a.right <= Math.min(window.innerWidth,b.right)+4 &&
            a.top >= Math.max(0,b.top)-4 && a.bottom <= Math.min(window.innerHeight,b.bottom)+4;
    };
    const portalLines = (root, mobile, video) => {
        const feed = mobile.closest(shortsFeedHost);
        if (!feed) return [];
        const onScreen = [...feed.querySelectorAll('video')].filter(v => painted(v) && feedVisibility(v) > 0);
        if (onScreen.length !== 1 || onScreen[0] !== video) return [];
        const windows = [...feed.querySelectorAll('.ytp-caption-window-container')].filter(node => {
            if (!visible(node) || root.contains(node) || mobile.contains?.(node)) return false;
            const owner = node.closest(shortsRoot);
            return !owner || owner === mobile;
        }).map(node => [...node.querySelectorAll('.ytp-caption-segment')]
            .filter(line => painted(line) && withinVideo(line,video))).filter(lines => lines.length);
        return windows.length === 1 ? windows[0] : [];
    };
    const shortMediaMotion = new WeakMap();
    const mediaLoads = new WeakMap(), seenMetadata = new WeakSet();
    const noteMetadata = event => {
        if (event.type !== 'loadedmetadata' || !event.target || seenMetadata.has(event)) return;
        seenMetadata.add(event);
        mediaLoads.set(event.target,(mediaLoads.get(event.target)||0)+1);
    };
    const mediaPriority = video => {
        const sample = shortMediaMotion.get(video);
        if (sample?.at && Date.now()-sample.at<750 && video.paused===false) return 1.20;
        return video.paused===false && (video.readyState||0)>=2 ? 1.08 : 1;
    };
    const feedVisibility = video => {
        if (!video.getBoundingClientRect) return 0;
        const r = video.getBoundingClientRect();
        const width = window.innerWidth, height = window.innerHeight;
        if (!(r.width > 0 && r.height > 0 && width > 0 && height > 0)) return 0;
        const h = Math.max(0, Math.min(height,r.bottom) - Math.max(0,r.top));
        const w = Math.max(0, Math.min(width,r.right) - Math.max(0,r.left));
        if (h * w < Math.min(r.width,width) * Math.min(r.height,height) * 0.6) return 0;
        return h * w * mediaPriority(video);
    };
    const centered = node => {
        if (!painted(node) || !node.getBoundingClientRect) return 0;
        const r = node.getBoundingClientRect(), w = window.innerWidth, h = window.innerHeight;
        if (!(w>0 && h>0 && r.width>=w*.35 && r.height>=h*.36 &&
            r.left<=w/2 && r.right>=w/2 && r.top<=h/2 && r.bottom>=h/2)) return 0;
        const area = Math.max(0, Math.min(w,r.right)-Math.max(0,r.left)) *
            Math.max(0, Math.min(h,r.bottom)-Math.max(0,r.top));
        if (area < w*h*.26 || area < Math.min(r.width,w)*Math.min(r.height,h)*.60) return 0;
        return area;
    };
    const nearbyMediaRoot = video => {
        const match = video.closest(shortsPlayerRoot);
        const ownsOnlyVideo = node => {
            const videos = [...node.querySelectorAll('video')].filter(painted);
            return videos.length === 1 && videos[0] === video;
        };
        if (match && ownsOnlyVideo(match)) return match;
        const first = video.parentElement;
        if (!first) return null;
        let root = null;
        // Captions can be siblings of the video wrapper. Stop at the nearest narrow branch;
        // never read body/document-level caption text or mix two videos in a shared ancestor.
        for (let i=0, next=first; i<3 && next && !/^(?:HTML|BODY|MAIN)$/i.test(next.tagName || '');
             i++, next=next.parentElement) {
            if (!ownsOnlyVideo(next)) break;
            root = next;
            if (next.querySelector('.ytp-caption-segment,.ytp-caption-window-container')) break;
        }
        return root;
    };
    const mediaFallback = (id,cardCount) => {
        const candidates = [...document.querySelectorAll('video')].flatMap(video => {
            const score = centered(video);
            if (!score || video.ended) return [];
            const card = video.closest(shortsRoot);
            if (card && (card.closest('[aria-hidden="true"]') || (routeCardID(card) && routeCardID(card)!==id))) return [];
            const root = nearbyMediaRoot(video);
            return root ? [{root,mobile:card||root,video,score,explicit:card ? routeCardID(card) : '',fallback:true,selection:'visible-video'}] : [];
        });
        // Only a same-origin, route-matching visible embed qualifies. Do not fetch a frame
        // or attempt to read cross-origin content; the caption scope is its own player root.
        for (const frame of document.querySelectorAll('iframe[src]')) {
            const score = centered(frame);
            if (!score) continue;
            try {
                const src = new URL(frame.src,location.href);
                if (src.origin !== location.origin ||
                    src.pathname.match(/^\/(?:embed|shorts)\/([\w-]{11})\/?$/)?.[1] !== id) continue;
                const inner = frame.contentDocument;
                if (!inner || new URL(inner.URL).origin !== location.origin) continue;
                const videos = [...inner.querySelectorAll('video')].filter(v => painted(v) && !v.ended);
                if (videos.length !== 1) continue;
                const video = videos[0], root = nearbyMediaRoot(video);
                if (root) candidates.push({root,mobile:root,video,score,explicit:id,fallback:true,frame,selection:'same-origin-frame'});
            } catch (_) { /* inaccessible or still loading: no candidate */ }
        }
        shortTrace.candidates(cardCount,candidates.length);
        candidates.sort((a,b)=>b.score-a.score);
        if (!candidates.length || (candidates.length>1 && candidates[1].score>candidates[0].score*.55)) return [];
        return [candidates[0]];
    };
    const players = () => {
        if (isShorts()) {
            const makeShort = card => {
                if (card.closest('[aria-hidden="true"]')) return [];
                // aria-hidden describes accessibility, not whether media paints. A player may
                // hide its internal video/CC from AX and expose a separate accessible control.
                const video = [...card.querySelectorAll('video')].filter(painted)
                    .sort((a,b) => feedVisibility(b) - feedVisibility(a))[0];
                // A reel may contain multiple players. Resolve the root from the chosen video, not selector order.
                const selectedRoot = video?.closest(shortsPlayerRoot);
                const root = selectedRoot && card.contains(selectedRoot) ? selectedRoot :
                    (card.querySelector(shortsPlayerRoot) || card);
                const score = video ? feedVisibility(video) : 0;
                const explicit = routeCardID(card);
                return score > 0 && (!explicit || explicit === watchID())
                    ? [{root, mobile: card, video, score, explicit, selection:'card'}] : [];
            };
            const cards = [...document.querySelectorAll(shortsRoot)];
            const matches = cards.flatMap(makeShort).sort((a,b) =>
                Number(!!b.explicit)-Number(!!a.explicit) || b.score-a.score);
            shortTrace.candidates(cards.length,matches.length);
            if (matches.length) {
                if (matches[1] && !matches[0].explicit && matches[1].score>matches[0].score*.78) {
                    const confirmed = matches.find(item => lastShortCard?.id===watchID() &&
                        lastShortCard.video===item.video);
                    return confirmed ? [confirmed] : [];
                }
                return matches.slice(0,1);
            }
            // Some mobile layouts own the live video under ytm-shorts-player, outside the reel-card renderer.
            // Don't substitute an explicitly mismatched reel or search the document for nearby previews.
            for (const host of document.querySelectorAll(shortsFeedHost)) {
                if (host.closest('[aria-hidden="true"]')) continue;
                const visibleVideos = [...host.querySelectorAll('video')].filter(v => painted(v) && feedVisibility(v)>0);
                if (visibleVideos.length !== 1) continue;
                const video = visibleVideos[0], owner = video.closest(shortsRoot);
                if (owner && routeCardID(owner) && routeCardID(owner) !== watchID()) continue;
                const selected=makeShort(host).map(item=>({...item,selection:'mobile-host'}));
                shortTrace.candidates(cards.length,selected.length);
                return selected;
            }
            return mediaFallback(watchID(),cards.length);
        }
        const desktop = document.querySelector('#movie_player');
        const mobile = document.querySelector('ytm-player, #player-container-id, #player-container');
        return [...new Set([desktop, mobile])].flatMap(root => {
            const video = [...(root?.querySelectorAll('video') || [])].find(painted);
            return video ? [{root, mobile, video}] : [];
        });
    };
    const activePlayer = () => players()[0];
    const adPlaying = root => root?.classList.contains('ad-showing') ||
        root?.classList.contains('ad-interrupting');
    const capture = player => {
        let lines = [...player.root.querySelectorAll('.ytp-caption-segment')].filter(painted);
        let source = 'player';
        if (!lines.length && isShorts() && player.mobile !== player.root) {
            lines = [...player.mobile.querySelectorAll('.ytp-caption-segment')].filter(line =>
                painted(line) && (!line.getBoundingClientRect || withinVideo(line,player.video)));
            source = 'card';
        }
        if (!lines.length && isShorts()) {
            lines = portalLines(player.root,player.mobile,player.video);
            source = 'portal';
        }
        const renderedTrack = [...(player.video.textTracks || [])].find(track => {
            if (track.mode !== 'showing') return false;
            const lang = track.language || '';
            return /^en(?:-|$)/i.test(lang) || (isShorts() && !lang &&
                /^(?:English|Английский|Angielski)(?:[\s(]|$)/i.test(track.label || '') &&
                ['subtitles','captions'].includes(track.kind));
        });
        const domText = normalize(lines.map(label).join(' '));
        const visibleText = domText ||
            [...(renderedTrack?.activeCues || [])].map(cue => (cue.text || '').replace(/<[^>]*>/g, '')).join(' ');
        const text = normalize(visibleText);
        const eligible = /[a-z]{2}/i.test(text) && !/[а-яё]/i.test(text) && text.length <= 420;
        return eligible ? {text, domLines: domText ? lines : [], source:domText ? source : 'textTrack'}
            : {text: '', domLines: [], source:'none'};
    };
    const placeOverlay = () => {
        if (!overlay || !scope) return;
        const css = overlay.style;
        if (!scope.fallback) {
            Object.assign(css,{position:'absolute',left:'8%',right:isShorts()?'18%':'8%',
                bottom:isShorts()?'max(23%, 6rem)':'max(20%, 4.5rem)'});
            return;
        }
        const rect = scope.video.getBoundingClientRect();
        const canvas = scope.video.ownerDocument?.defaultView || window;
        Object.assign(css,{position:'fixed',
            left:Math.max(0,rect.left+rect.width*.08)+'px',
            right:Math.max(0,canvas.innerWidth-rect.right+rect.width*.18)+'px',
            bottom:Math.max(0,canvas.innerHeight-rect.bottom+Math.max(74,rect.height*.22))+'px'});
    };
    const sync = () => {
        const now = Date.now();
        const t = scope?.video?.currentTime;
        const mediaClock = isShorts() && overlayMediaUntil !== null && Number.isFinite(t);
        if (overlay && (mediaClock ? t >= overlayMediaUntil : now >= overlayUntil) &&
            overlay.style.visibility !== 'hidden') {
            overlay.style.visibility = 'hidden';
            overlay.firstChild.textContent = '';
            updateMask();
        }
        for (const [seq, item] of pending) {
            if (now - item.at > MAX_LAG_MS) pending.delete(seq);
        }
        const id = watchID();
        if (!enabled || !id || document.hidden) { if (scope) reset(); return; }
        const foundPlayers = players();
        if (isShorts()) shortTrace.select(foundPlayers[0]);
        const candidates = foundPlayers.filter(({root, video}) => !video.seeking && !video.ended && !adPlaying(root));
        const matched = candidates.map(player => ({player, ...capture(player)}));
        // Prefer the root that actually contains the visible source captions.
        const chosen = matched.find(x => x.text) ||
            matched.find(x => x.player.root === scope?.root) || matched[0];
        if (!chosen) {
            if (isShorts()) {
                setShortStatus(foundPlayers.length ? 'player-busy' : 'no-player');
                if (!foundPlayers.length) { fallbackSeen = null; if (scope?.fallback) reset(); }
            }
            if (scope && (scope.id !== id || scope.video.seeking || scope.video.ended || adPlaying(scope.root))) reset();
            updateMask();
            return; // Brief DOM/layout gaps are not a playback boundary.
        }
        const {player: {root, video, mobile, explicit, fallback, frame}, text, domLines, source} = chosen;
        const kind = isShorts() ? 'short' : 'watch';
        const media = kind === 'short' ? (video.currentSrc || '') : '';
        if (isShorts()) {
            if (fallback && (fallbackSeen?.id !== id || fallbackSeen?.video !== video ||
                             fallbackSeen?.media !== media)) {
                if (scope) reset();
                fallbackSeen = {id,video,media};
                setShortStatus('awaiting-route');
                return; // Give viewport a second sample after a swipe or embed replacement.
            }
            if (!fallback) fallbackSeen = null;
            const old = lastShortCard;
            const load = mediaLoads.get(video)||0, position = video.currentTime;
            const changingRoute = old && old.id !== id;
            const sameElement = old?.video === video;
            const restartedTimeline = Number.isFinite(position) && Number.isFinite(old?.position) &&
                old.position-position>.75;
            if (changingRoute && sameElement && old.media===media &&
                (explicit!==id || (load===old.load && !restartedTimeline))) {
                if (scope) reset();
                if (blockedReuse?.id!==id || blockedReuse.video!==video)
                    blockedReuse={id,video,texts:new Set()};
                if (text && !blockedReuse.texts.has(text)) {
                    blockedReuse.texts.add(text);
                    if (blockedReuse.texts.size>4) blockedReuse.texts.delete(blockedReuse.texts.values().next().value);
                }
                setShortStatus('awaiting-route');
                return; // New URL/card ID alone does not establish that the retained video changed.
            }
            if (sameElement && (changingRoute || old.media!==media)) {
                const texts = new Set(blockedReuse?.id===id && blockedReuse.video===video
                    ? blockedReuse.texts : []);
                if (previousSource?.video===video && previousSource.text) texts.add(previousSource.text);
                carryCue = texts.size ? {id,video,media,texts} : null;
            }
            blockedReuse = null;
            if (old?.id === id && (old.card !== mobile || old.video !== video) &&
                explicit !== id && old.video !== video && !(media && old.media === media && old.video.isConnected === false)) {
                if (scope) reset();
                setShortStatus('awaiting-route');
                return; // A feed swipe can switch the player before the URL changes.
            }
            lastShortCard = {id, card: mobile, video, media, load, position};
            setShortStatus(text ? 'source' : 'no-source',source,explicit===id);
        } else {
            lastShortCard = null;
            fallbackSeen = null;
            blockedReuse = null;
            carryCue = null;
        }
        if (!scope || scope.kind !== kind || scope.id !== id || scope.video !== video || scope.media !== media) {
            reset();
            scope = {id, kind, root, video, media, domLines, fallback, frame};
        } else {
            scope.root = root;
            scope.domLines = domLines;
            scope.fallback = fallback;
            scope.frame = frame;
        }
        updateMask(overlay && overlay.style.visibility === 'visible' ? domLines : []);
        if (overlay && overlay.parentNode !== scope.root &&
            overlay.style.visibility !== 'hidden') scope.root.appendChild(overlay);
        if (overlay && overlay.style.visibility !== 'hidden') placeOverlay();
        if (isShorts() && carryCue?.id===id && carryCue.video===video && carryCue.media===media) {
            if (carryCue.texts.has(text)) { setShortStatus('awaiting-route'); return; }
            carryCue = null; // A blank interval or distinct eligible cue ends the subtitle carryover.
        }
        if (isShorts() && explicit !== id && previousSource?.id !== id && previousSource?.text === text) return;
        if (text) previousSource = {id, text, video};
        while (heldFrames.length && now - lastPaint >= MIN_REPLACE_MS) {
            const item = heldFrames.shift();
            if (window.rtLocalRussian.render(item.sourceEpoch, item.seq, item.translated, true) === true) break;
        }
        // sync can also be called by render; keep sample count bounded by time.
        if (!text || text === lastText) return;
        const remaining = CUE_POLL_MS - (now - lastSentAt);
        if (remaining > 0) {
            if (isShorts()) shortLifecycle.trailingCue(remaining);
            return;
        }
        lastSentAt = now;
        lastText = text;
        const seq = ++serial;
        pending.set(seq, {at: now});
        if (isShorts()) shortTrace.bump('captured');
        send({kind: 'cue', epoch: epoch(), sequence: String(seq), text});
    };
    window.rtLocalRussian = {
        shortStatus() { return isShorts() ? {...shortStatus} : {stage:'not-short'}; },
        shortLifecycleStatus() { return shortLifecycle.debug(); },
        setShortDiagnostics(value,consent) {
            shortTrace.set(isShorts() && value===true,typeof consent==='string' && consent.length<=40 ? consent : '');
            if (isShorts() && value===true) shortLifecycle.refreshDiagnostics();
        },
        copyShortDiagnostics(expectedID) {
            if (!isShorts() || typeof expectedID!=='string' || watchID()!==expectedID) return null;
            sync();
            const metrics=shortTrace.snapshot();
            return metrics ? {stamp:shortTrace.stamp(),metrics} : null;
        },
        shortDiagnosticsEpochIsCurrent(expectedID,stamp) {
            if (!isShorts() || typeof expectedID!=='string' || watchID()!==expectedID ||
                typeof stamp!=='string') return false;
            sync();
            return stamp===shortTrace.stamp();
        },
        restart() {
            if (!enabled) return false;
            reset();
            if (isShorts()) {
                finish(job);
                job = null;
                shortStatusAt = -Infinity;
                shortLifecycle.manual();
            }
            sync();
            if (isShorts()) tick();
            return true;
        },
        setEnabled(value) {
            if (enabled === value) return;
            enabled = value;
            previousSource = null;
            lastShortCard = null;
            fallbackSeen = null;
            blockedReuse = null;
            carryCue = null;
            shortStatusAt = -Infinity;
            reset();
            if (job) finish(job);
            job = null;
            shortLifecycle.stateChanged();
        },
        render(sourceEpoch, seq, translated, alreadySynced = false) {
            if (!alreadySynced) sync();
            const source = pending.get(seq);
            if (!scope || epoch() !== sourceEpoch || !Number.isSafeInteger(seq) ||
                seq <= lastShown || !source || typeof translated !== 'string' ||
                !/[а-яё]/i.test(translated) || translated.length > 850) {
                if (isShorts()) shortTrace.bump('rejected');
                return false;
            }
            const now = Date.now();
            if (overlay && overlay.style.visibility !== 'hidden' && now - lastPaint < MIN_REPLACE_MS) {
                if (!heldFrames.some(item => item.seq === seq)) {
                    heldFrames.push({sourceEpoch, seq, translated});
                    if (isShorts()) shortTrace.bump('queued');
                    heldFrames.sort((a,b) => a.seq - b.seq);
                    if (heldFrames.length > MAX_HELD_FRAMES) heldFrames.shift();
                }
                return 'held';
            }
            lastShown = seq;
            for (const previous of pending.keys()) if (previous <= seq) pending.delete(previous);
            if (!overlay) {
                overlay = document.createElement('div');
                overlay.setAttribute('role', 'presentation');
                overlay.setAttribute('aria-hidden', 'true');
                Object.assign(overlay.style, {position:'absolute', left:'8%', right:isShorts()?'18%':'8%',
                    bottom:isShorts()?'max(23%, 6rem)':'max(20%, 4.5rem)',
                    top:'auto', pointerEvents:'none', zIndex:'70', textAlign:'left',
                    color:'white', boxSizing:'border-box', overflow:'hidden',
                    background:'rgba(0,0,0,.85)', borderRadius:'6px', padding:'0 .35em',
                    font:'600 clamp(14px, 3.8vw, 28px)/1.24 system-ui', minHeight:'2.48em'});
                const lines = document.createElement('span');
                Object.assign(lines.style, {display:'block', overflowWrap:'anywhere'});
                overlay.appendChild(lines);
                scope.root.appendChild(overlay);
            }
            placeOverlay();
            overlay.firstChild.textContent = normalize(translated);
            overlay.style.visibility = 'visible';
            updateMask(scope.domLines);
            overlayUntil = now + DISPLAY_MS;
            overlayMediaUntil = isShorts() && Number.isFinite(scope.video.currentTime)
                ? scope.video.currentTime + DISPLAY_MS / 1000 : null;
            lastPaint = now;
            if (isShorts()) shortTrace.bump('painted');
            return true;
        }
    };
    function finish(j) {
        if (!j || j.done) return;
        j.done = true;
        const settings = j.settings;
        if (!j.user && j.opened && j.dismiss && settings?.getAttribute('aria-expanded') === 'true' &&
            watchID() === j.id && visible(settings)) settings.click();
    }
    function onManual(e) {
        if (!e.isTrusted || !job || !e.target?.closest) return;
        const cc = isShorts() && e.target.closest(shortsCCSelector);
        if ((cc && captionMenu(label(cc))) ||
            e.target.closest(rowsSelector + ', .ytp-settings-button, .ytp-subtitles-button, ' + shortsOverflowSelector) ||
            mobileSetting(normalize(e.target.closest(buttonSelector)?.getAttribute('aria-label')))) {
            job.user = true;
            finish(job);
        }
    }
    document.addEventListener('pointerdown', onManual, true);
    document.addEventListener('keydown', onManual, true);
    function tick() {
        const id = watchID();
        if (!id) { job = null; return; }
        if (!job || job.id !== id) {
            job = {id, until: Date.now() + 16000, next: Date.now() + 500, phase: 'open', opened: false};
        }
        const j = job;
        if (!enabled || j.done || document.hidden || Date.now() < j.next) return;
        if (Date.now() > j.until) { finish(j); return; }
        const active = activePlayer();
        if (!active) return;
        const {root, mobile, video, fallback} = active;
        if (fallback && (scope?.id !== id || scope.video !== video)) return;
        if (adPlaying(root)) {
            if (!j.opened) j.until = Date.now() + 16000;
            return;
        }
        if (video.readyState < 1 || video.ended) return;
        const rows = [...new Set([...root.querySelectorAll(rowsSelector),
            ...(fallback ? [] : document.querySelectorAll('ytm-menu-popup-renderer button,ytm-menu-item[role="button"]'))])]
            .filter(visible);
        const click = (node, phase) => {
            if (watchID() !== id) return;
            j.phase = phase;
            j.next = Date.now() + 260;
            node.click();
        };
        if (j.phase === 'open') {
            if (isShorts() && capture(active).text) { finish(j); return; }
            if (rows.length) { j.user = true; finish(j); return; }
            if (isShorts()) {
                const direct = [...new Set([root,mobile])].flatMap(node =>
                    [...node.querySelectorAll(shortsCCSelector)]).find(e => visible(e) &&
                    (e.classList.contains('ytp-subtitles-button') || captionMenu(label(e))));
                if (isToggleOn(direct)) { finish(j); return; }
                if (isToggleOff(direct) && !direct.disabled && direct.getAttribute('aria-disabled') !== 'true') {
                    click(direct, 'selected');
                    finish(j);
                    return;
                }
            }
            const settings = [...root.querySelectorAll('.ytp-settings-button')].find(visible) ||
                (isShorts() ? [...root.querySelectorAll(shortsOverflowSelector)].find(visible) : null) ||
                [...(mobile?.querySelectorAll(buttonSelector) || [])]
                    .find(e => visible(e) && mobileSetting(normalize(e.getAttribute('aria-label') || e.title)));
            if (!settings || settings.disabled || settings.getAttribute('aria-disabled') === 'true') return;
            if (settings.getAttribute('aria-expanded') === 'true') { j.user = true; finish(j); return; }
            j.settings = settings;
            j.opened = true;
            j.dismiss = true;
            click(settings, 'captionMenu');
            return;
        }
        if (j.phase === 'captionMenu') {
            const row = rows.find(e => captionMenu(label(e)));
            if (row) {
                if (isShorts() && isToggleOn(row)) { finish(j); return; }
                if (isShorts() && isToggleOff(row)) { j.dismiss = false; click(row, 'selected'); finish(j); return; }
                click(row, 'tracks');
            }
            return;
        }
        if (j.phase === 'tracks') {
            const native = rows.find(e => russian(label(e)));
            const english = rows.find(e => /^(?:English|Английский|Angielski)(?:[\s(]|$)/i.test(label(e)));
            const track = native || english;
            if (track) {
                if (track.getAttribute('aria-checked') === 'true') { finish(j); return; }
                j.dismiss = false;
                click(track, 'selected');
                finish(j);
            }
        }
    }
    // Route and media ownership remain in sync(); this layer only schedules that bounded work and
    // owns subscriptions. It neither mutates History nor requests media/track bytes.
    function makeShortSubtitleRecovery() {
        const DOM = window.MutationObserver, IO = window.IntersectionObserver;
        const supported = typeof DOM === 'function' && typeof window.setTimeout === 'function' &&
                          typeof window.clearTimeout === 'function';
        const mediaSelector = 'video,iframe[src]';
        const captionSelector = '.ytp-caption-segment,.ytp-caption-window-container';
        const uiSelector = rowsSelector + ', .ytp-settings-button, .ytp-overflow-button';
        const readiness = ['loadedmetadata','loadeddata','canplay','play','playing','pause','timeupdate',
            'seeking','seeked','emptied','durationchange','ratechange','ended'];
        const delays = [180,480,1000,1600];
        let observer = null, iframeObserver = null, intersection = null;
        let observed = new Set(), media = null, tracks = new Set(), route = null;
        let timeout = null, due = Infinity, retries = 0, lastRun = -Infinity, suspended = false;
        let checkedFallback = null, lastClockWake = -Infinity;
        const now = () => Date.now();
        const active = () => supported && enabled && isShorts() && watchID() && !document.hidden && !suspended;
        const onTrack = () => schedule(0);
        const onTrackList = () => { bindTracks(); schedule(0); };
        function bindTracks() {
            const next = new Set(media?.textTracks || []);
            for (const track of tracks) if (!next.has(track)) track.removeEventListener?.('cuechange',onTrack);
            for (const track of next) if (!tracks.has(track)) track.addEventListener?.('cuechange',onTrack);
            tracks = next;
        }
        const onActiveMedia = event => {
            noteMetadata(event);
            if (event.type === 'timeupdate' && media) {
                const t = media.currentTime, old = shortMediaMotion.get(media);
                if (Number.isFinite(t)) {
                    const moved = old && t > old.t;
                    shortMediaMotion.set(media,{t,at:moved ? now() : old?.at});
                    if (old && t < old.t-.7 && scope?.video===media) {
                        reset(); // Safari can loop a short without a fresh seek callback.
                    } else {
                        if ((!overlay && !heldFrames.length) || now()-lastClockWake<240) return;
                        lastClockWake=now();
                    }
                }
            }
            if (event.type === 'emptied' || event.type === 'seeking') {
                if (scope?.video === media) reset();
                if (event.type === 'emptied') fallbackSeen = null;
            }
            schedule(0);
        };
        function bindMedia(next) {
            if (next === media) return;
            iframeObserver?.disconnect();
            iframeObserver = null;
            for (const type of readiness) media?.removeEventListener?.(type,onActiveMedia);
            for (const type of ['addtrack','removetrack','change'])
                media?.textTracks?.removeEventListener?.(type,onTrackList);
            media = next;
            for (const track of tracks) track.removeEventListener?.('cuechange',onTrack);
            tracks.clear();
            for (const type of readiness) media?.addEventListener?.(type,onActiveMedia);
            for (const type of ['addtrack','removetrack','change'])
                media?.textTracks?.addEventListener?.(type,onTrackList);
            bindTracks();
            const ctx = media?.ownerDocument;
            if (ctx && ctx !== document && scope?.frame && ctx.documentElement) {
                // scope.frame is admitted only by the same-origin, route-bound fallback.
                iframeObserver = new DOM(onMutations);
                iframeObserver.observe(ctx.documentElement,mutationOptions);
            }
        }
        const capable = e => e?.matches?.(mediaSelector) || e?.matches?.(captionSelector) || e?.matches?.(uiSelector);
        const relevant = node => {
            if (node?.nodeType === 3) return !!node.parentElement?.closest?.(captionSelector);
            return capable(node) || !!node?.querySelector?.(mediaSelector+','+captionSelector+','+uiSelector);
        };
        const mutationOptions = {subtree:true,childList:true,characterData:true,attributes:true,
            attributeFilter:['src','hidden','aria-hidden','video-id','data-video-id','aria-expanded']};
        function onMutations(list) {
            const wanted = list.some(m => m.type==='characterData' ? relevant(m.target) :
                m.type==='attributes' ? (capable(m.target) || m.target?.matches?.(shortsRoot+','+shortsFeedHost)) :
                !!m.target?.closest?.(captionSelector) ||
                    [...m.addedNodes,...m.removedNodes].some(relevant));
            if (wanted || watchID() !== route) schedule(0);
        }
        const observeCandidates = entries => {
            if (entries) { schedule(0); return; }
            if (!intersection) return;
            const next = new Set(document.querySelectorAll(mediaSelector));
            for (const elem of observed) if (!next.has(elem)) intersection.unobserve(elem);
            for (const elem of next) if (!observed.has(elem)) intersection.observe(elem);
            observed = next;
        };
        const preSelectionMedia = event => {
            noteMetadata(event);
            if (event.target !== media && event.target?.matches?.(mediaSelector)) schedule(0);
        };
        function connect() {
            if (observer || !document.documentElement) return;
            observer = new DOM(onMutations);
            observer.observe(document.documentElement,mutationOptions);
            if (typeof IO === 'function') intersection = new IO(observeCandidates,{threshold:[0,.35,.60,.85,1]});
            for (const type of readiness) document.addEventListener(type,preSelectionMedia,true);
            document.addEventListener('load',preSelectionMedia,true); // visible same-origin frame navigation
        }
        function disconnect() {
            observer?.disconnect();
            observer = null;
            intersection?.disconnect();
            intersection = null;
            observed.clear();
            bindMedia(null);
            for (const type of readiness) document.removeEventListener?.(type,preSelectionMedia,true);
            document.removeEventListener?.('load',preSelectionMedia,true);
            if (timeout !== null) window.clearTimeout(timeout);
            timeout = null;
            due = Infinity;
        }
        function schedule(delay, cueDeadline=false) {
            if (!active()) return;
            // Captures are independently capped at 120ms by sync(). A pending changed
            // cue may wake at its exact deadline even if a DOM event just sampled it.
            const when = Math.max(now()+delay,cueDeadline ? now()+1 : lastRun+85);
            if (timeout !== null && when >= due) return;
            if (timeout !== null) window.clearTimeout(timeout);
            due = when;
            timeout = window.setTimeout(run,Math.max(0,when-now()));
        }
        function run() {
            timeout = null;
            due = Infinity;
            if (!active()) { stateChanged(); return; }
            lastRun = now();
            if (route !== watchID()) {
                route = watchID();
                retries = 0;
                checkedFallback = null;
                if (scope?.id !== route) reset();
            }
            try {
                connect();
                observeCandidates();
                sync();
                bindMedia(scope?.video || null);
                tick();
            } catch (_) {
                // App observer/subscription exceptions get the same bounded reattach, not
                // an endless retry or an exception payload containing page text.
                reset();
                disconnect();
                if (retries<delays.length) schedule(delays[retries++]);
                return;
            }
            // The first missing-player probes are finite. A later real DOM/media event wakes us
            // by itself. Existing caption UI has a separate 16s bounded job and no reload.
            if (!scope && fallbackSeen?.id === route && checkedFallback !== fallbackSeen) {
                checkedFallback = fallbackSeen;
                schedule(150); // Exactly one confirmation for a genuinely observed, late fallback.
            } else if (!scope && retries < delays.length) {
                shortTrace.bump('recoveries');
                schedule(delays[retries++]);
            }
            else if (scope && job && !job.done && job.phase !== 'open' && now() <= job.until)
                schedule(Math.max(100,job.next-now()));
            else if (scope && job && !job.done && retries < delays.length && now() <= job.until)
                schedule(delays[retries++]);
        }
        function stateChanged() {
            if (active()) {
                if (watchID()!==route) { route=watchID(); retries=0; checkedFallback=null; }
                connect();
                schedule(0);
            } else {
                if (route !== null && scope) reset();
                disconnect();
                route = null;
                retries = 0;
                checkedFallback = null;
                if (document.hidden || suspended) {
                    lastShortCard = null;
                    fallbackSeen = null;
                    previousSource = null;
                    blockedReuse = null;
                    carryCue = null;
                }
            }
        }
        function heartbeat() {
            if (!supported) return;
            if (!active()) { if (observer || route !== null) stateChanged(); return; }
            // Cheap URL/liveness/expiry check only: no player inventory scans during speech pauses.
            if (route!==watchID() || (media && media.isConnected===false)) schedule(0);
            else if ((overlay && overlay.style.visibility!=='hidden') || heldFrames.length) schedule(0);
        }
        return {supported,stateChanged,heartbeat,
            trailingCue(delay) { schedule(delay,true); },
            refreshDiagnostics() { schedule(0); },
            manual() { retries=0; checkedFallback=null; schedule(0); },
            pagehide() { suspended=true; stateChanged(); },
            pageshow() { suspended=false; stateChanged(); },
            debug() { return {watchers:observed.size,boundTracks:tracks.size,boundMedia:media?1:0,
                recoveryAttempts:retries}; }};
    }
    const shortLifecycle = makeShortSubtitleRecovery();
    document.addEventListener('seeking', event => {
        // Shorts binds this only to its active media, including an admitted nested frame.
        if (shortLifecycle.supported && isShorts()) return;
        if (!scope || !event?.target || event.target === scope.video) reset();
    }, true);
    document.addEventListener('visibilitychange', () => {
        if (shortLifecycle.supported && isShorts()) shortLifecycle.stateChanged();
        else sync();
    }, true);
    for (const name of ['popstate','hashchange','resize','fullscreenchange','webkitfullscreenchange','yt-navigate-finish'])
        (name.includes('fullscreen') || name.startsWith('yt-') ? document : window)
            .addEventListener?.(name,shortLifecycle.stateChanged,true);
    window.addEventListener?.('pagehide',shortLifecycle.pagehide);
    window.addEventListener?.('pageshow',shortLifecycle.pageshow);
    setInterval(() => { if (!shortLifecycle.supported || !isShorts()) sync(); }, CUE_POLL_MS);
    setInterval(() => { if (!shortLifecycle.supported || !isShorts()) tick(); }, 300);
    if (shortLifecycle.supported) setInterval(shortLifecycle.heartbeat,650);
    tick();
})();
