# kzABooks

一个桌面阅读器：用纸质书风格读书，在同一窗口安排日程、查词和翻译。

- 阅读：书库、阅读设置、标注和笔记，继承自 AionBooks。
- 日程：独立的本地周视图，支持创建、编辑和提醒，不同步到在线日历。
- 翻译：单词优先查已导入的离线词典，未命中再查在线词典；查不到不会自动用 AI。短语和句子使用你自己配置的兼容 Chat Completions 的服务。测试连接只发送固定试句，不保存设置。

## 在 Windows 从源码运行

需要 Node.js 24 和 npm。在项目根目录运行：

```powershell
npm ci
npm start
```

这是源码预览版，不提供安装包和自动更新。数据独立保存到 `%APPDATA%\kzABooks`；不会自动接管原 AionBooks 或个人版 k 的数据。日程保存在该目录的 `schedule` 子目录。

### 启用离线词典（可选）

从 [ECDICT 源仓库](https://github.com/skywind3000/ECDICT)获取 `ecdict.csv`，用 Python 3 在本机转换。离线词库数据不随本仓库分发：

```powershell
python scripts/import-ecdict.py "C:\path\to\ecdict.csv"
```

转换完成后重启应用。未导入时仍能用在线词典；在线服务有时只能返回英文释义。

## 数据说明

书库、日程和阅读记录保存到本机。单词未命中本地词典时，所查单词会发给 Wiktionary 或 Free Dictionary API。AI 翻译只把相应文字发给你配置的服务，使用你自己的密钥，可能产生 API 费用。不要把应用数据、密钥、个人书籍或日程提交到仓库。

## 来源和许可

kzABooks 基于 [TheGreatAion 的 AionBooks](https://github.com/TheGreatAion/aion-books)，保留上游作者署名和 [MIT 许可证](LICENSE)。kzA Yan 增加了日程和翻译入口，并调整了阅读器主题与界面。日程由 kzA Yan 使用 Codex 辅助开发，采用常见的周历布局；这是独立项目，不与任何日历服务关联。

kzABooks 中由 kzA Yan 有权授权的新增和修改内容，也按 MIT 许可证发布。上游和第三方组件保留各自的版权声明与许可。

各组件、词库及字体的来源和适用许可见 [第三方声明](THIRD-PARTY-NOTICES.md)。

## 测试

```powershell
npm run test:unit
npm run test:app
```

