(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('trApiForm');
  const field = id => $(id).value.trim();
  const fields = ['trEndpoint', 'trModel', 'trKey', 'trInstructions'];
  const apiControls = [...fields, 'trTest', 'trSave'];
  const sample = 'The morning light fell across the open book.';
  const isWord = text => Boolean(text) && !/\s/.test(text) && text.length <= 40;
  let ready = false;
  let configLoading = null;
  let run = 0;
  const config = settings => {
    $('trEndpoint').value = settings.endpoint || '';
    $('trModel').value = settings.model || '';
    $('trInstructions').value = settings.instructions || '';
    $('trKey').value = '';
    $('trKey').placeholder = settings.hasKey ? '已设置，留空保留' : '输入该服务的密钥';
    $('trConfigured').textContent = settings.hasKey ? '已配置' : '未配置';
    ready = true;
  };
  function open() {
    if (ready || configLoading) return;
    apiControls.forEach(id => { $(id).disabled = true; });
    configLoading = window.aion.translationSettings()
      .then(result => {
        if (result.error) throw new Error(result.error);
        config(result);
      })
      .catch(() => { $('trApiStatus').textContent = '无法读取 API 设置，请重新打开翻译。'; })
      .finally(() => { configLoading = null; apiControls.forEach(id => { $(id).disabled = false; }); });
  }
  $('trGoSettings').onclick = () => {
    $('trSettings').open = true;
    $('trSettings').querySelector('summary').focus();
    $('trSettings').scrollIntoView({ block: 'nearest' });
  };
  const show = (source, text, canCopy = false) => {
    $('trOutput').hidden = false;
    $('trSource').textContent = source;
    $('trResult').textContent = text;
    $('trCopy').hidden = !canCopy;
    $('trCopy').textContent = '复制';
  };
  const resetOutput = () => {
    run++;
    $('trOutput').hidden = true;
    $('trRun').disabled = false;
    const value = field('trInput');
    $('trRoute').textContent = value ? (isWord(value) ? '将查词典' : '将用 AI 翻译') : '单词查词典，短语和句子用 AI';
  };
  $('trInput').addEventListener('input', resetOutput);
  $('trClear').onclick = () => {
    $('trInput').value = '';
    resetOutput();
    $('trInput').focus();
  };
  $('trCopy').onclick = async () => {
    try { await navigator.clipboard.writeText($('trResult').textContent); $('trCopy').textContent = '已复制'; }
    catch (_) { $('trCopy').textContent = '请手动复制'; }
  };
  $('trLookup').onsubmit = async e => {
    e.preventDefault();
    const text = field('trInput');
    const id = ++run;
    if (!text) return show('原文为空', '请先输入一个单词、短语或句子。');
    const word = isWord(text);
    const label = word ? '词典' : 'AI 翻译';
    $('trRun').disabled = true;
    show(label, word ? '正在查词…' : '正在翻译…');
    try {
      const value = await (word ? window.aion.wordCard(text) : window.aion.translate(text));
      if (id !== run) return;
      if (value.error) return show(label, value.error);
      if (!word) return show(label, value.text, true);
      if (!value.found) return show('词典', '没有查到这个词，未使用 AI。');
      const { word: head, phonetic, translation, definition } = value.entry;
      const result = [[head, phonetic && '/' + phonetic + '/'].filter(Boolean).join('  '), translation, definition].filter(Boolean).join('\n\n');
      show(value.source === 'local' ? '离线词典' : '在线词典', result, true);
    } catch (_) {
      if (id === run) show(label, '请求未完成，请重试。');
    } finally {
      if (id === run) $('trRun').disabled = false;
    }
  };
  const submitApi = async test => {
    if (!form.reportValidity()) return;
    const payload = { endpoint: field('trEndpoint'), model: field('trModel'), apiKey: field('trKey'), instructions: field('trInstructions') };
    apiControls.forEach(id => { $(id).disabled = true; });
    $('trApiStatus').textContent = test ? '正在用固定试句测试…' : '正在保存…';
    try {
      const result = await (test ? window.aion.testTranslationSettings(payload) : window.aion.saveTranslationSettings(payload));
      if (result.error) $('trApiStatus').textContent = result.error + (test ? ' 未更改已保存的设置。' : '');
      else if (test) $('trApiStatus').textContent = '连接成功（未保存）\n试句：' + sample + '\n译文：' + result.text;
      else {
        config(result.settings);
        $('trApiStatus').textContent = '已保存。书内与翻译栏都使用这套设置。';
      }
    } catch (_) {
      $('trApiStatus').textContent = test ? '测试未完成，未保存设置。' : '未能确认是否保存，请重新打开翻译检查。';
    } finally { apiControls.forEach(id => { $(id).disabled = false; }); }
  };
  $('trTest').onclick = () => submitApi(true);
  form.onsubmit = e => { e.preventDefault(); submitApi(false); };
  fields.forEach(id => $(id).addEventListener('input', () => { $('trApiStatus').textContent = ''; }));
  $('trInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('trLookup').requestSubmit(); }
  });
  window.TranslationPanel = { open };
})();

