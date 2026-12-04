(() => {
  const original = new WeakMap();
  const attributes = ['title', 'aria-label', 'placeholder'];
  const content = 'script, style, textarea, [contenteditable], [translate=no], blockquote, .toc-item, .sr-hit, #rTitle, #rAuthor, #rChapter, .cover, .ns-title, .ns-author, .pick-title, .pick-author, [data-open] .t, [data-open] .a, .hero-cover, .hero-quote, .tl-text .t, .tl-text .a, .cp-book h3, .cp-book .a, .np-word, .np-body, .np-def, .mark .quote, .desc, .path, #shelfNav [data-shelf] .label';
  const english = {
    '翻译': 'Translate', '词典': 'Dictionary', '词典 · 在线': 'Dictionary · Online',
    '查询中…': 'Looking up…', '选中一个单词再查。': 'Select a single word.',
    '翻译中…': 'Translating…', '思考中…': 'Thinking…',
    '继续问：这句怎么理解…': 'Ask about this passage…', '问': 'Ask',
    '在 Wiktionary 里查': 'Look up on Wiktionary',
  };
  const phrases = window.AionChinese;
  const counts = [
    [/^(\d+) (?:book|books)$/, '$1 本书'],
    [/^(\d+) (?:passage|passages)$/, '$1 条摘录'],
    [/^(\d+\+?) (?:match|matches)(…?)$/, '$1 条结果$2'],
    [/^(\d+) pages? left$/, '还剩 $1 页'],
    [/^(\d+) min$/, '$1 分钟'],
    [/^(\d+) min read today$/, '今天已读 $1 分钟'],
    [/^Finished in (\d{4})$/, '$1 年读完'],
    [/^Browse all (\d+) books?$/, '浏览全部 $1 本书'],
    [/^Read aloud stops in (\d+) minutes$/, '$1 分钟后停止朗读'],
    [/^(\d+) books gathered$/, '已找到 $1 本书'],
    [/^(\d+) (?:book|books) added to your library$/, '已添加 $1 本书'],
    [/^(\d+) (?:book|books) chosen$/, '已选中 $1 本书'],
    [/^(\d+) series$/, '$1 个系列'],
    [/^Nothing found for “(.+)”$/, '未找到“$1”'],
    [/^No setting matches “(.+)”\.$/, '没有与“$1”匹配的设置。'],
    [/^Couldn’t open this book: (.+)$/, '无法打开书籍：$1'],
    [/^Go to bookmark: (.+)$/, '跳转到书签：$1'],
    [/^Rated (\d+) out of 5$/, '评分 $1 / 5'],
    [/^(\d+) stars?$/, '$1 星'],
    [/^Chapter (\d+)$/, '第 $1 章'],
    [/^(\d+) of (\d+) min read today$/, '今天已读 $1 / $2 分钟'],
    [/^Today’s (\d+) minutes: done$/, '已达成今天的 $1 分钟目标'],
    [/^(\d+) books? · (\d+) finished · (\d+) highlights? · (\d+) bookmarks?$/, '$1 本书 · $2 本读完 · $3 处高亮 · $4 个书签'],
    [/^(\d+) pages? left · (\d+%)$/, '剩余 $1 页 · $2'],
    [/^(\d+) min left · (\d+%)$/, '剩余 $1 分钟 · $2'],
    [/^(\d+) h (\d+) min left · (\d+%)$/, '剩余 $1 小时 $2 分钟 · $3'],
    [/^(\d+) h left · (\d+%)$/, '剩余 $1 小时 · $2'],
    [/^under a minute left · (\d+%)$/, '剩余不到 1 分钟 · $1'],
    [/^The end · (\d+%)$/, '已到书末 · $1'],
    [/^(\d+) (?:new book|new books) from your watched folder$/, '从监控文件夹添加了 $1 本新书'],
    [/^Exported notes from (\d+) books?$/, '已导出 $1 本书的笔记'],
    [/^Backed up (\d+) books?$/, '已备份 $1 本书'],
    [/^Remove from (.+)$/, '从「$1」移除'],
    [/^Next in (.+)$/, '系列待续：$1'],
  ];
  let language = 'en';

  function translate(value) {
    const key = value.trim().replace(/\s+/g, ' ');
    let localized = Object.hasOwn(phrases, key) ? phrases[key] : undefined;
    if (localized === undefined) {
      const pattern = counts.find(([re]) => re.test(key));
      if (pattern) localized = key.replace(...pattern);
    }
    return localized === undefined ? value : value.replace(value.trim(), () => localized);
  }

  function update(node, attribute) {
    const value = attribute ? node.getAttribute(attribute) : node.data;
    if (!value) return;
    const slot = attribute || 'text';
    const values = original.get(node) || {};
    const previous = values[slot];
    const source = previous?.rendered === value ? previous.source : value;
    const rendered = language === 'zh-CN' ? translate(source) : (Object.hasOwn(english, source.trim()) ? english[source.trim()] : source);
    if (!previous && source === rendered) return;
    values[slot] = { source, rendered };
    original.set(node, values);
    if (value === rendered) return;
    if (attribute) node.setAttribute(attribute, rendered);
    else node.data = rendered;
  }

  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentElement && !node.parentElement.closest(content)) update(node);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.closest(content)) return;
    for (const attribute of attributes) update(node, attribute);
    for (const child of node.childNodes) visit(child);
  }

  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        if (!record.target.closest(content)) update(record.target, record.attributeName);
      } else if (record.type === 'characterData') visit(record.target);
      else for (const node of record.addedNodes) visit(node);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: attributes });

  window.AionLocale = {
    setLanguage(value) {
      const next = value === 'en' ? 'en' : 'zh-CN';
      if (language === next && document.documentElement.lang === next) return;
      language = next;
      document.documentElement.lang = next;
      visit(document.body);
    },
  };
})();
