# THE BLACK RESIDENCE Guest Guide

宿泊者向けWebマニュアル（Netlify）とワイン注文システム。

| フォルダ | 内容 |
|---|---|
| `site/` | Netlifyで公開されるファイル。`index.html`＝ゲスト用マニュアル、`admin/`＝管理画面、`config.js`＝Apps ScriptのURL |
| `google-apps-script/` | スプレッドシート「BR Wine 管理」に貼る `Code.gs` の控え（公開されない） |
| `test/` | Apps Script と Square を再現したテスト（`node api.test.js` / `node ui.test.js`） |

`main` に変更が入ると、Netlifyが自動で公開します。
`Code.gs` を変えたときは、Apps Script に貼り替えて「デプロイを管理 → 新バージョン」が必要です。
