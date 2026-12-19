const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('RussianTube/LocalRussianCaptions.js', 'utf8');

function fixture(layout = 'mobile-only') {
    let caption = 'Hello there', overlay = null, now = 0, hidden = false, regularRootOverride;
    const cowShorts = layout === 'cow-shorts';
    const shortFixture = layout.startsWith('shorts') || cowShorts;
    const mobileHost = layout === 'shorts-host', portalLayout = layout === 'shorts-portal';
    const unrecognized = layout === 'shorts-orphan', framed = layout === 'shorts-frame';
    let ambiguousMedia = false, foreignFrame = false;
    let duplicatePortal = false, foreignPortal = false, cssHidden = false;
    const ccUI = layout === 'shorts-cc' || layout === 'shorts-overflow';
    let ccEnabled = false, menuOpen = false, ccClicks = 0, overflowClicks = 0;
    let shortBActive = false, shortBCaption = 'A different voice', activeAppendCount = 0;
    const messages = [], timers = [], events = {};
    let sourceOpacity, sourcePriority;
    const sourceStyle = {getPropertyValue: () => sourceOpacity, getPropertyPriority: () => sourcePriority,
        setProperty: (_k,v,p) => { sourceOpacity=v; sourcePriority=p; },
        removeProperty: () => { sourceOpacity=undefined; sourcePriority=undefined; }};
    const line = {style: sourceStyle, get innerText() { return caption; }, getAttribute: () => null,
        closest: () => null, getClientRects: () => [1]};
    const video = {readyState: 1, closest: () => null, getClientRects: () => [1]};
    const stale = {...video, getClientRects: () => []};
    const secondLine = {...line, get innerText() { return shortBCaption; }};
    const rect = active => ({top:active?0:900,bottom:active?800:1700,left:0,right:400,height:800,width:400});
    video.getBoundingClientRect = () => rect(!shortBActive);
    const second = {...video, getBoundingClientRect: () => rect(shortBActive)};
    const makeShort = (element, segment) => ({
        getAttribute: () => null, closest: () => null, getClientRects: () => [1],
        querySelector: () => null, classList: {contains: () => false},
        querySelectorAll: q => q === 'video' ? [element] : q === '.ytp-caption-segment' ? [segment] : [],
        appendChild(node) { overlay = node; node.parentNode = this; activeAppendCount++; }
    });
    const shortPlayers = [makeShort(video, line), makeShort(second, secondLine)];
    const menuToggle = {...line, get innerText() { return 'Субтитры'; },
        getAttribute: a => a === 'aria-checked' ? String(ccEnabled) : null,
        click() { ccEnabled = !ccEnabled; ccClicks++; menuOpen = false; }};
    const direct = {...line, classList: {contains: c => c === 'ytp-subtitles-button'},
        getAttribute: a => a === 'aria-pressed' ? String(ccEnabled) : null,
        click() { ccEnabled = !ccEnabled; ccClicks++; }};
    const overflow = {...line, getAttribute: a => a === 'aria-expanded' ? String(menuOpen) : null,
        click() { menuOpen = !menuOpen; overflowClicks++; }};
    if (ccUI) for (const [i, root] of shortPlayers.entries()) {
        const original = root.querySelectorAll;
        root.querySelectorAll = q => {
            if (q === '.ytp-caption-segment' && !ccEnabled) return [];
            if (q.includes('.ytp-menuitem')) return menuOpen ? [menuToggle] : [];
            if (q === '.ytp-overflow-button') return layout === 'shorts-overflow' ? [overflow] : [];
            if (q.includes('.ytp-subtitles-button')) return layout === 'shorts-cc' ? [direct] : [];
            return original(q);
        };
        // Simulate multiple roots in one card; querySelector returns the unrelated warm-up player.
        const card = {...root, contains: x => x === root,
            querySelector: () => shortPlayers[1-i]};
        (i ? second : video).closest = q => q.startsWith('#shorts-player') ? root : null;
        root.card = card;
    }
    const shortCards = cowShorts ? shortPlayers.map(root => ({...root,
        querySelector: q => q.includes('#shorts-player') ? root : null
    })) : shortPlayers.map(root => root.card || root);
    const playerRoot = shortPlayers[0], oldMobile = shortCards[0];
    const smallCaptionRect = () => ({top:122,bottom:154,left:25,right:380,width:355,height:32});
    const portalLine = {...line, get innerText() { return caption; }, getBoundingClientRect:smallCaptionRect};
    const ownedPortal = {...line, querySelectorAll: q => q === '.ytp-caption-segment' ? [portalLine] : [],
        closest: q => foreignPortal && q.startsWith('ytd-reel-video-renderer') ? shortCards[1] : null};
    const anotherPortal = {...ownedPortal};
    const host = {...playerRoot,
        contains: e => e === playerRoot,
        querySelectorAll: q => q === 'video' ? [video] :
            q === '.ytp-caption-window-container' ? (duplicatePortal ? [ownedPortal,anotherPortal] : [ownedPortal]) : [],
        closest: q => q.startsWith('ytm-shorts-player') ? host : null};
    if (mobileHost || portalLayout) {
        video.closest = q => q.startsWith('#shorts-player') ? playerRoot : null;
        playerRoot.contains = () => false;
        if (portalLayout) {
            const read = playerRoot.querySelectorAll;
            playerRoot.querySelectorAll = q => q === '.ytp-caption-segment' ? [] : read(q);
            oldMobile.closest = q => q.startsWith('ytm-shorts-player') ? host : null;
        }
    }
    const makePlayer = (element, hasLines) => ({
        querySelector: q => q === 'video' ? element : null,
        classList: {contains: () => false},
        querySelectorAll: q => q === 'video' ? [element] :
            q === '.ytp-caption-segment' && hasLines ? [line] : [],
        appendChild(node) { overlay = node; node.parentNode = this; activeAppendCount++; }
    });
    const main = makePlayer(video, true);
    const wrapper = {...main, tagName:'DIV', querySelector: () => null,
        querySelectorAll: q => q === 'video' ? [video] : []};
    const ownedRoot = {...main, tagName:'DIV',
        querySelector: q => q.includes('ytp-caption') ? line : null};
    const previewRoot = {...shortPlayers[1], tagName:'DIV',
        querySelector: q => q.includes('ytp-caption') ? secondLine : null};
    wrapper.parentElement = ownedRoot;
    if (unrecognized || framed) {
        video.paused = true;
        video.parentElement = wrapper;
        video.currentSrc = 'blob:clip-a';
        second.parentElement = previewRoot;
    }
    const frame = {
        get src() { return (foreignFrame ? 'https://other.invalid' : 'https://m.youtube.com') + '/embed/Gvhu1lX0UDw'; },
        get contentDocument() {
            if (foreignFrame) throw Error('Cross-origin content must not be accessed');
            return {URL: this.src, querySelectorAll: q => q === 'video' ? [video] : []};
        },
        getClientRects: () => [1], getBoundingClientRect: () => rect(true)
    };
    const desktop = layout === 'desktop' ? main : layout === 'duplicate-roots' ?
        makePlayer({...video}, false) : layout === 'hidden-desktop' ? makePlayer(stale, false) : null;
    const mobile = layout === 'desktop' ? null : main;
    const loc = {protocol: 'https:', hostname: 'm.youtube.com',
        pathname: shortFixture ? '/shorts/Gvhu1lX0UDw' : '/watch', search: '?v=Gvhu1lX0UDw',
        origin:'https://m.youtube.com',href:'https://m.youtube.com/shorts/Gvhu1lX0UDw'};
    const doc = {
        get hidden() { return hidden; },
        querySelector: q => q === '#movie_player' ? (regularRootOverride || desktop) :
            q === 'ytm-player, #player-container-id, #player-container' ? (regularRootOverride || mobile) : null,
        querySelectorAll: q => (mobileHost || portalLayout) && q.startsWith('ytm-shorts-player') ? [host] :
            framed && q === 'iframe[src]' ? [frame] :
            unrecognized && q === 'video' ? [video,second] :
            !mobileHost && !unrecognized && !framed && shortFixture && (cowShorts ? q.split(',').includes('ytd-reel-video-renderer-cow') :
            q.startsWith('ytd-reel-video-renderer')) ? shortCards : [],
        addEventListener: (e, f) => { events[e] = f; },
        createElement: () => ({style: {}, setAttribute(){},
            appendChild(n) { this.firstChild = n; }, remove() { overlay = null; }})
    };
    if (layout === 'shorts-aria-hidden') {
        // Video and CC presentation are omitted from AX, but still physically visible.
        line.closest = q => q === '[aria-hidden="true"]' ? line : null;
        video.closest = q => q === '[aria-hidden="true"]' ? video : null;
    }
    const window = {innerHeight:800, innerWidth:400, webkit: {messageHandlers: {localRussianCue: {
        postMessage: m => messages.push(m)
    }}}};
    new Function('location','document','window','setInterval','getComputedStyle',
        'URLSearchParams','Date',source)(loc, doc, window, fn => timers.push(fn),
        e => ({visibility: e === line && cssHidden ? 'hidden' : 'visible'}), URLSearchParams, {now: () => now});
    const api = window.rtLocalRussian;
    return {
        events, loc, video, api, messages,
        get text() { return overlay?.style.visibility === 'visible' ? overlay.firstChild.textContent : undefined; },
        get box() { return overlay; },
        get sourceOpacity() { return sourceOpacity; },
        setSourceOpacity(p) { sourceStyle.setProperty('opacity',p,''); },
        get appends() { return activeAppendCount; },
        replaceRegularRoot() { regularRootOverride = makePlayer(video, true); return regularRootOverride; },
        swipe({updateURL = true} = {}) {
            shortBActive = true;
            if (updateURL) loc.pathname = '/shorts/otherVideo1';
        },
        secondCaption(value) { shortBCaption = value; },
        duplicatePortal(value) { duplicatePortal = value; },
        foreignPortal(value) { foreignPortal = value; },
        setExplicitRemount() {
            shortCards[1].getAttribute = k => k === 'video-id' ? 'Gvhu1lX0UDw' : null;
            shortBActive = true;
        },
        hideCaptionCSS(value) { cssHidden = value; },
        overlapPreloaded(value) {
            ambiguousMedia = value;
            second.getBoundingClientRect = () => rect(ambiguousMedia || shortBActive);
        },
        foreignFrame(value) { foreignFrame = value; },
        bareBody() { video.parentElement = {...ownedRoot,tagName:'BODY'}; },
        anotherVisibleVideoInRoot() { wrapper.querySelectorAll = q => q === 'video' ? [video,second] : []; },
        setCaption(value) { caption = value; },
        setHidden(value) { hidden = value; events.visibilitychange(); },
        advance(ms = 120) { now += ms; timers[0](); },
        uiTick(ms = 300) { now += ms; timers[1](); timers[0](); },
        get ccClicks() { return ccClicks; }, get overflowClicks() { return overflowClicks; },
        disableNativeCC() { ccEnabled = false; },
        lastCue() { return messages.filter(x => x.kind === 'cue').at(-1); },
        render(cue, text = 'Русский текст') {
            return api.render(cue.epoch, Number(cue.sequence), text);
        }
    };
}

for (const layout of ['desktop','mobile-only','duplicate-roots','hidden-desktop']) {
    const f = fixture(layout);
    f.advance();
    assert.equal(f.messages.length, 0);
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue()?.text, 'Hello there', layout);
    assert.equal(f.render(f.lastCue(), 'Привет'), true, layout);
    assert.equal(f.text, 'Привет');
    assert.equal(f.render(f.lastCue(), 'Дубль'), false);
    assert.equal(f.text, 'Привет');
}

{
    // Continuously revised English at 120 ms, with 240/360/480 ms result latency.
    const f = fixture();
    f.api.setEnabled(true);
    const queue = [], displayed = [];
    for (let i = 0; i < 30; i++) {
        f.setCaption('Rolling English words ' + i);
        f.advance();
        const cue = f.lastCue();
        queue.push({cue, at: i + [4,2,3][i % 3]});
        for (const q of queue.filter(q => q.at === i).reverse()) {
            f.render(q.cue, 'Русская реплика ' + q.cue.sequence);
        }
        const painted = Number(f.text?.match(/(\d+)$/)?.[1]);
        if (painted && painted !== displayed.at(-1)) displayed.push(painted);
    }
    assert.equal(f.messages.filter(x => x.kind === 'cue').length, 30);
    assert.ok(displayed.length >= 5, `Expected ongoing Russian throughout rolling speech: ${displayed}`);
    assert.ok(displayed.every((seq, i) => i === 0 || seq > displayed[i - 1]));
    assert.equal(f.appends, 1, 'Rapid updates must reuse one position and line block');
    console.log(`Rapid speech fixture: ${displayed.length} ordered overlays from 30 revisions`);
}

for (const invalidate of [
    f => { f.loc.search = '?v=otherVideo1'; f.advance(); },
    f => { f.video.seeking = true; f.events.seeking(); f.advance(); f.video.seeking = false; f.advance(); },
    f => { f.api.setEnabled(false); f.api.setEnabled(true); f.advance(); },
    f => { f.setHidden(true); f.setHidden(false); f.advance(); }
]) {
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    const before = f.lastCue();
    assert.equal(f.render(before), true);
    f.setCaption('Pending English');
    f.advance();
    const pending = f.lastCue();
    assert.equal(pending.epoch, before.epoch);
    invalidate(f);
    assert.equal(f.text, undefined);
    assert.equal(f.render(pending), false, 'Late translation from invalidated session must be rejected');
    const after = f.lastCue();
    assert.notEqual(after.epoch, pending.epoch);
    assert.equal(f.render(after), true);
}

{
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    const old = f.lastCue();
    f.advance(4001);
    assert.equal(f.render(old), false, 'Never display a result older than the latency bound');
    f.setCaption('Fresh English');
    f.advance();
    assert.equal(f.render(f.lastCue()), true);
    f.setCaption('');
    f.advance(3400);
    assert.equal(f.text, undefined, 'Overlay expires even if there is no replacement cue');
}

console.log('Local Russian captions: 4 layouts, rapid/mixed delays, epoch resets, and timeout passed');

{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const before = f.lastCue();
    assert.equal(before.text, 'Hello there', 'Only the viewport-active Short provides its cue');
    assert.equal(f.render(before), true);
    assert.equal(f.box.style.top, 'auto');
    assert.equal(f.box.style.minHeight, '2.48em');
    assert.equal(f.box.firstChild.style.webkitLineClamp, undefined, 'Long sentences are not clipped');
    f.setCaption('English progressive cue');
    f.advance(120);
    const pending = f.lastCue();
    assert.equal(f.render(pending, 'Русский следующий текст'), 'held');
    assert.equal(f.text, 'Русский текст', 'Minimum dwell avoids flashing');
    f.swipe({updateURL:false});
    f.advance();
    assert.equal(f.lastCue(), pending, 'Wait for route confirmation after physical feed swipe');
    assert.equal(f.text, undefined);
    f.swipe();
    f.advance();
    assert.equal(f.text, undefined);
    assert.equal(f.render(pending), false, 'Late output from the previous feed card is rejected');
    const next = f.lastCue();
    assert.notEqual(next.epoch, before.epoch);
    assert.equal(next.text, 'A different voice');
    assert.equal(f.render(next, 'Новый ролик'), true);
    assert.equal(f.text, 'Новый ролик');
    f.secondCaption('');
    f.advance(3500);
    assert.equal(f.text, undefined, 'No source cue means no invented Russian output');
}
{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const old = f.lastCue();
    f.secondCaption('Hello there');
    f.swipe();
    f.advance();
    assert.equal(f.lastCue(), old, 'Text left over across a route change must not be re-used');
    assert.equal(f.render(old), false);
    f.secondCaption('New English audio');
    f.advance();
    assert.equal(f.lastCue().text, 'New English audio');
}
console.log('Shorts: viewport selection, stale swipe rejection, readable bottom overlay and no-source behavior passed');

{
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.render(f.lastCue(), 'Первая реплика'), true);
    f.setCaption('Last English cue');
    f.advance();
    const last = f.lastCue();
    assert.equal(f.render(last, 'Оставшаяся реплика'), 'held');
    f.advance(480);
    assert.equal(f.text, 'Оставшаяся реплика', 'Final cue is applied after dwell even with no later speech');
    assert.equal(f.appends, 1);
}

{
    const f = fixture('shorts');
    f.setCaption('');
    f.video.textTracks = [{mode:'hidden', language:'en', activeCues:[{text:'Hidden audio'}]}];
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue(), undefined);
    f.video.textTracks[0].mode = 'showing';
    f.video.textTracks[0].activeCues = [{text:'<b>Visible</b> English audio'}];
    f.advance();
    assert.equal(f.lastCue().text, 'Visible English audio');
}

{
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    f.advance(2200);
    assert.equal(f.render(first, 'Первая реплика'), true, 'An on-time but >1.5 s translation must render');
    const before = f.box;
    const mount = f.replaceRegularRoot();
    f.advance(120);
    assert.equal(f.box, before, 'DOM replacement must reuse the subtitle block');
    assert.equal(f.box.parentNode, mount, 'Visible caption is remounted after DOM rebuild');
    assert.equal(f.text, 'Первая реплика');
    for (let i=0; i<10; i++) {
        f.setCaption('Normal speech sentence ' + i);
        f.advance(1300);
        const current = f.lastCue();
        assert.equal(current.epoch, first.epoch, 'Same movie after DOM replacement retains its epoch');
        f.advance(i % 2 ? 750 : 1800);
        assert.equal(f.render(current, 'Очередная реплика ' + i), true);
        assert.equal(f.text, 'Очередная реплика ' + i);
    }
    f.setCaption('');
    f.advance(3500);
    assert.equal(f.text, undefined);
}
console.log('Slow regular playback, DOM remount, and bounded overlay expiry passed');

{
    const f = fixture('cow-shorts');
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue()?.text, 'Hello there',
        'Live desktop Shorts uses ytd-reel-video-renderer-cow / #shorts-player');
    assert.equal(f.render(f.lastCue()), true);
    assert.equal(f.text, 'Русский текст');
}

for (const [extra, expected] of [[23,true],[24,true],[29,true],[33,true],[34,false]]) {
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    for (let i=0; i<extra; i++) {
        f.setCaption('Rapid English revision '+i);
        f.advance();
    }
    assert.equal(f.render(first), expected, 'first cue at '+(120*extra)+' ms with '+extra+' new revisions');
}
{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    for (let i=0; i<29; i++) {
        f.setCaption('Rapid English revision '+i);
        f.advance();
    }
    f.swipe();
    f.advance();
    const next = f.lastCue();
    assert.notEqual(next.epoch, first.epoch);
    assert.equal(f.render(first), false);
    assert.equal(f.render(next, 'Новый ролик'), true);
    assert.equal(f.render(first), false);
}
console.log('Rapid speech + slow response: 5 age boundaries and delayed swipe passed');

{
    const f = fixture();
    f.video.paused = true;
    f.video.currentTime = 87.5;
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    assert.equal(f.render(first), true);
    assert.equal(f.api.restart(), true);
    assert.equal(f.text, undefined);
    f.advance();
    const current = f.lastCue();
    assert.notEqual(current.epoch, first.epoch);
    assert.equal(current.text, first.text);
    assert.equal(f.render(first), false);
    assert.equal(f.render(current), true);
    assert.equal(f.video.paused, true);
    assert.equal(f.video.currentTime, 87.5);
}
console.log('Manual restart recaptures current cue without unpausing or seeking');

for (const layout of ['shorts-cc','shorts-overflow']) {
    const f = fixture(layout);
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue(), undefined, 'CC starts off, without any English source cues');
    for (let i=0; i<5; i++) f.uiTick();
    assert.equal(f.ccClicks, 1, 'Use the explicit CC switch in the active reel, once');
    assert.equal(f.overflowClicks, Number(layout === 'shorts-overflow'));
    const first = f.lastCue();
    assert.equal(first?.text, 'Hello there');
    assert.equal(f.render(first), true);
    f.disableNativeCC();
    f.api.restart();
    for (let i=0; i<5; i++) f.uiTick();
    assert.equal(f.ccClicks, 2, 'Manual restart retries CC for Shorts instead of resetting only the translator');
    assert.notEqual(f.lastCue()?.epoch, first.epoch);
    assert.equal(f.render(first), false);
    assert.equal(f.render(f.lastCue()), true);
    f.api.restart();
    for (let i=0; i<5; i++) f.uiTick();
    assert.equal(f.ccClicks, 2, 'Restart never flips already enabled CC off');
}

{
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.render(f.lastCue(), 'Первая реплика'), true);
    f.setCaption('Second utterance');
    f.advance();
    assert.equal(f.render(f.lastCue(), 'Вторая реплика'), 'held');
    f.setCaption('Third utterance');
    f.advance();
    assert.equal(f.render(f.lastCue(), 'Третья реплика'), 'held');
    f.advance(360);
    assert.equal(f.text, 'Вторая реплика');
    f.advance(600);
    assert.equal(f.text, 'Третья реплика', 'Previously queued sentence must not be overwritten');
}
console.log('Shorts: active video root, direct/overflow captions switches, restart and FIFO passed');

{
    const f = fixture();
    f.setSourceOpacity('.8');
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.sourceOpacity, '.8', 'English stays visible before any translation');
    assert.equal(f.render(f.lastCue()), true);
    assert.equal(f.sourceOpacity, '0', 'Only a valid visible Russian overlay suppresses rendered English');
    f.setCaption('More English');
    f.advance();
    assert.equal(f.lastCue().text, 'More English', 'Opacity leaves caption capture intact');
    f.advance(3401);
    assert.equal(f.sourceOpacity, '.8', 'Expiration restores original inline opacity');
    f.setCaption('Fresh captions');
    f.advance();
    assert.equal(f.render(f.lastCue()), true);
    f.api.restart();
    assert.equal(f.sourceOpacity, '.8', 'Restart restores English until it has another translation');
    assert.equal(f.render(f.lastCue()), true);
    f.api.setEnabled(false);
    assert.equal(f.sourceOpacity, '.8', 'Disabling translation always restores English');
}
console.log('Translated overlay masks English DOM only while visible, with reversible styles');

{
    const f = fixture('shorts-host');
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue()?.text, 'Hello there', 'Mobile ytm-shorts-player can own the video without any reel card');
    assert.equal(f.render(f.lastCue()), true);
    assert.equal(f.api.shortStatus().source, 'player');
}
{
    const f = fixture('shorts-portal');
    f.api.setEnabled(true);
    f.duplicatePortal(true);
    f.advance();
    assert.equal(f.lastCue(), undefined, 'Two simultaneous portals cannot be safely attributed');
    f.duplicatePortal(false);
    f.foreignPortal(true);
    f.advance();
    assert.equal(f.lastCue(), undefined, 'Never borrow a window that belongs to a different feed card');
    f.foreignPortal(false);
    f.advance();
    assert.equal(f.lastCue()?.text, 'Hello there');
    assert.equal(f.api.shortStatus().source, 'portal');
    assert.equal(f.render(f.lastCue()), true, 'English in a separate portal can still be translated');
}
{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const before = f.lastCue();
    f.setExplicitRemount();
    f.advance();
    const next = f.lastCue();
    assert.equal(next.text, 'A different voice');
    assert.notEqual(before.epoch,next.epoch);
    assert.equal(f.render(before), false);
    assert.equal(f.render(next), true, 'A different card explicitly bound to the same route can recover');
}
console.log('Mobile host outside reel cards, unique scoped portal, and explicitly bound remount passed');

{
    const f = fixture('shorts-aria-hidden');
    f.api.setEnabled(true);
    f.hideCaptionCSS(true);
    f.advance();
    assert.equal(f.lastCue(), undefined, 'CSS-hidden captions are not displayed');
    const status = () => f.messages.filter(x => x.kind === 'shortStatus').at(-1);
    assert.deepEqual(status(), {kind:'shortStatus',stage:'no-source',source:'none',matched:'no'});
    f.hideCaptionCSS(false);
    f.advance(240);
    const cue = f.lastCue();
    assert.equal(cue?.text, 'Hello there', 'ARIA-only hiding on painted active media/CC does not block capture');
    assert.deepEqual(status(), {kind:'shortStatus',stage:'source',source:'player',matched:'no'});
    assert.equal(f.render(cue),true);
    f.api.restart();
    f.advance();
    assert.notEqual(f.lastCue().epoch,cue.epoch);
    assert.equal(f.render(cue),false);
    assert.ok(f.messages.filter(x => x.kind === 'shortStatus').every(m =>
        Object.keys(m).sort().join(',') === 'kind,matched,source,stage'), 'Diagnostic does not carry media or caption text');
}
{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.setCaption('');
    f.video.textTracks = [{mode:'showing',language:'',label:'English (automatic)',kind:'captions',
        activeCues:[{text:'Active English track'}]}];
    f.advance();
    assert.equal(f.lastCue()?.text,'Active English track');
    assert.equal(f.api.shortStatus().source,'textTrack');
}
console.log('Viewport-painted AX-hidden Shorts, non-sensitive diagnostic statuses and known English track labels passed');

{
    const f = fixture('shorts-orphan');
    f.api.setEnabled(true);
    f.overlapPreloaded(true);
    f.advance();
    assert.equal(f.lastCue(), undefined, 'Two central videos with substantial overlap are ambiguous');
    f.overlapPreloaded(false);
    f.advance();
    assert.equal(f.lastCue(), undefined, 'Fallback requires a second stable sample');
    f.advance();
    const before = f.lastCue();
    assert.equal(before.text, 'Hello there', 'Use English sibling CC of the unique painted active video');
    assert.equal(f.video.paused, true);
    assert.equal(f.render(before), true);
    assert.equal(f.box.style.position, 'fixed', 'Without a known positioned container anchor the overlay to the video rectangle');
    f.loc.pathname = '/shorts/otherVideo1';
    f.setCaption('Still playing the outgoing clip');
    f.advance(240);
    f.advance(240);
    assert.equal(f.lastCue(), before);
    assert.equal(f.render(before), false);
    f.video.currentSrc = 'blob:clip-b';
    f.setCaption('Really a new cue');
    f.advance();
    f.advance();
    assert.equal(f.lastCue().text,'Really a new cue');
    assert.notEqual(f.lastCue().epoch,before.epoch);
}
{
    const f = fixture('shorts-frame');
    f.api.setEnabled(true);
    f.foreignFrame(true);
    f.advance();
    f.advance();
    assert.equal(f.lastCue(),undefined);
    f.foreignFrame(false);
    f.advance();
    f.advance();
    const current = f.lastCue();
    assert.equal(current?.text,'Hello there','Only the route-linked visible same-origin frame can provide English');
    assert.equal(f.render(current),true);
    f.loc.pathname = '/shorts/otherVideo1';
    f.advance();
    assert.equal(f.render(current),false);
}
console.log('Generic visible paused player, preloaded ambiguity, route swipes and strictly scoped frames passed');

for (const shallowRoot of ['bareBody','anotherVisibleVideoInRoot']) {
    const f = fixture('shorts-orphan');
    f[shallowRoot]();
    f.api.setEnabled(true);
    f.advance();
    f.advance();
    assert.equal(f.lastCue(),undefined,
        'Do not borrow global captions or captions in an ancestor shared by unrelated painted videos');
}
