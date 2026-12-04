
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const base=process.env.K_TEST_BASE||path.join(__dirname,'../..');
const read=f=>fs.readFileSync(path.join(base,f),'utf8');
test('window title and bundled K icon are branded without changing the storage identity',()=>{
 assert.match(read('main.js'),/title: 'k',/);
 assert.match(read('src/index.html'),/<title>k<\/title>/);
 assert.match(read('main.js'),/['"]k-icon\.png['"]/);
 assert.equal(JSON.parse(read('package.json')).name,'kzabooks');
});
test('calendar tracks resolved reading theme and offers four choices in both editors',()=>{
 assert.match(read('main.js'),/schedule\?\.setTheme\(theme\)/);
 assert.match(read('lib/schedule/main.js'),/function setTheme/);
 assert.match(read('lib/schedule/renderer/paper-lavender.css'),/data-theme="dusk"/);
 const html=read('lib/schedule/renderer/index.html');
 assert.match(html,/id="qcColor"/);
 assert.match(html,/id="evColor"/);
 for(const key of ['lilac','mist','pine','amber']) assert.equal([...html.matchAll(new RegExp('value="'+key+'"','g'))].length,2);
});
