const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {resolve} = require('node:path');
const src = readFileSync(resolve(__dirname, '../RussianTube/AutoRussianCaptions.js'), 'utf8');
function fixture({type = 'translated', locale = 'en', mobile = false, foreign = false} = {}) {
    const ru = locale === 'ru';
    const us = {settings: 'Settings', cc: 'Subtitles/CC', translate: 'Auto-translate',
        russian: 'Russian', off: 'Off', english: 'English (auto-generated)'};
    const labels = ru ? {settings: 'Настройки', cc: 'Субтитры', translate: 'Автоперевод',
        russian: 'Русский', off: 'Откл.', english: 'Английский (создано автоматически)'} : us;
    let panel, selected, ticks, clock = 0, ad = false, settingsClicks = 0;
    const loc = {protocol:'https:',hostname:foreign?'example.com':'m.youtube.com',
        pathname:'/watch',search:'?v=Gvhu1lX0UDw'};
    const listeners = {};
    const video = {readyState: 2, ended: false};
    function entry(label, role, click, checked = false) {
        return {innerText: label, click, title: label, getClientRects: () => [1],
            closest: () => null, getAttribute: attr => attr === 'role' ? role :
            attr === 'aria-label' ? label : attr === 'aria-checked' ? String(checked) : null};
    }
    const settings = entry(labels.settings, 'button', () => {
        settingsClicks++; panel = panel ? null : 'settings';
    });
    const readSetting = settings.getAttribute;
    settings.getAttribute = a => a === 'aria-expanded' ? String(!!panel) : readSetting(a);
    const choose = lang => () => { selected = lang; panel = null; };
    const getRows = () => {
        if (panel === 'settings') return type === 'none' ? [entry('Quality', 'menuitem', () => {throw Error('wrong control');})] :
            [entry(labels.cc + (selected === 'ru' ? ' English >> ' + labels.russian : ' ' + labels.off), 'menuitem', () => {panel='tracks';})];
        if (panel === 'tracks') return [entry(labels.off,'menuitemradio',choose('off'),!selected),
            ...(type === 'native' ? [entry(labels.russian,'menuitemradio',choose('ru'))] :
            [entry(labels.english,'menuitemradio',choose('en'),selected==='en'),
             ...(type === 'translated' || (type === 'needs-track' && selected) ?
                [entry(labels.translate,'menuitemradio',() => {panel='languages';})] : [])])];
        if (panel === 'languages') return [entry('Romanian','menuitemradio',choose('ro')),
            entry(labels.russian,'menuitemradio',choose('ru'))];
        return [];
    };
    const root = {classList:{contains: c=>ad && c === 'ad-showing'},querySelector: () => video,
        querySelectorAll: s => s === '.ytp-settings-button' || s === 'button,[role="button"]' ? [settings] : getRows()};
    const doc = {hidden:false, addEventListener:(k, fn)=>{listeners[k]=fn;},
        querySelector:s=>s==='#movie_player'&&mobile?null:root, querySelectorAll:()=>[]};
    vm.runInNewContext(src,{location:loc,document:doc,URLSearchParams,Set,
        Date:{now:()=>clock},getComputedStyle:()=>({visibility:'visible'}),setInterval:f=>{ticks=f;}});
    return {
        run(n=100){for(let i=0;i<n;i++){clock+=300;ticks?.();}return selected;},
        setAd:v=>{ad=v;}, navigate:()=>{loc.search='?v=ABCDEFGHIJK';selected=null;panel=null;},
        openManually:()=>{panel='settings';},
        manual:()=>listeners.pointerdown?.({isTrusted:true,target:{closest:()=>({})}}),
        state:()=>({selected,panel,settingsClicks}),
    };
}
test('native Russian wins',()=>assert.equal(fixture({type:'native',locale:'ru'}).run(),'ru'));
test('auto-translate picks Russian and runs again on watch navigation',()=>{const f=fixture();assert.equal(f.run(),'ru');f.navigate();assert.equal(f.run(),'ru');});
test('mobile settings accessibility label',()=>assert.equal(fixture({locale:'ru',mobile:true}).run(),'ru'));
test('enables a source track, then opens newly available translation',()=>assert.equal(fixture({type:'needs-track'}).run(),'ru'));
test('leaves original captions if translation unavailable',()=>assert.equal(fixture({type:'no-translate'}).run(),'en'));
test('no captions does not click unrelated settings; menu is closed',()=>{const f=fixture({type:'none'});assert.equal(f.run(),undefined);assert.equal(f.state().panel,null);});
test('no cross-site activity',()=>{const f=fixture({foreign:true});f.run();assert.equal(f.state().settingsClicks,0);});
test('leaves user menus alone',()=>{const f=fixture();f.openManually();f.run();assert.equal(f.state().settingsClicks,0);});
test('does not open settings over an ad; user can cancel automation',()=>{const f=fixture();f.setAd(true);f.run(20);assert.equal(f.state().settingsClicks,0);f.setAd(false);f.run(2);f.manual();assert.notEqual(f.run(),'ru');});
