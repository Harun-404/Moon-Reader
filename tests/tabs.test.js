// Tab manager with a mocked Electron: closing the last tab keeps the window open on an empty bookshelf tab; the window X still quits.
const test=require('node:test'),assert=require('node:assert');
const Module=require('module'),path=require('path'),fs=require('fs'),os=require('os');
const ipc={};const events=[];
class FakeWC{constructor(){this.h={};this.destroyed=false}on(e,f){this.h[e]=f}send(){}focus(){}isDestroyed(){return this.destroyed}executeJavaScript(js){return Promise.resolve(js.includes('flush')?true:undefined)}loadURL(){return Promise.resolve()}close(){this.destroyed=true;setImmediate(()=>this.h.destroyed&&this.h.destroyed())}setVisualZoomLevelLimits(){}setWindowOpenHandler(){}}
class FakeView{constructor(){this.webContents=new FakeWC()}setBackgroundColor(){}setBounds(){}setVisible(){}}
let lastWin;
class FakeWin{constructor(){lastWin=this;this.h={};this.dead=false;this.contentView={addChildView(){},removeChildView(){}}}on(e,f){this.h[e]=f}show(){}focus(){}restore(){}isDestroyed(){return this.dead}isMinimized(){return false}isMaximized(){return false}getContentBounds(){return{width:100,height:100}}destroy(){this.dead=true;events.push('window destroyed')}
  userClose(){const ev={preventDefault(){}};this.h.close&&this.h.close(ev)}}
const electron={BrowserWindow:FakeWin,WebContentsView:FakeView,dialog:{},ipcMain:{on(e,f){ipc[e]=f},handle(){}}};
const orig=Module._load;Module._load=function(r,...a){return r==='electron'?electron:orig.call(this,r,...a)};
const {createTabs}=require('../src/tabs.js');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'t-'));
let n=0;const sess=[];
const server={newSession(){const s={token:'tok'+String(n++).padStart(3,'0')+'xxxxxxxxxxxxxxx',cur:null,setCurrent(f){this.cur=f;return Promise.resolve()}};sess.push(s);return s},dropSession(){},urlFor(){return'http://x'}};
const store={paths:{settings:path.join(dir,'s.json')},addRecent:async()=>{}};
const tabs=createTabs({server,store,dataDir:dir,windowOptions:{webPreferences:{}},wirePage(){},paneInset:0});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('closing the last tab lands on the bookshelf instead of quitting', async () => {
  const pdf = path.join(dir, 'a.pdf'); fs.writeFileSync(pdf, 'x');
  await tabs.open(pdf); await sleep(30);
  const w = lastWin; assert.ok(!w.isDestroyed()); assert.equal(sess.length, 1); assert.equal(sess[0].cur, pdf);
  ipc['tabs:close']({}, sess[0].token.slice(0, 12)); await sleep(50);
  assert.ok(!w.isDestroyed(), 'window must stay open');
  assert.equal(sess[0].cur, null, 'the same tab becomes the empty Library tab');
  ipc['tabs:close']({}, sess[0].token.slice(0, 12)); await sleep(50);
  assert.ok(!w.isDestroyed()); assert.equal(sess.filter(s => !s.shelf).length, 1, 'closing the empty bookshelf tab does nothing');
  await tabs.open(pdf); await sleep(50);
  assert.ok(!w.isDestroyed());
  w.userClose(); await sleep(200);
  assert.ok(w.isDestroyed(), 'the window close button still quits');
});
