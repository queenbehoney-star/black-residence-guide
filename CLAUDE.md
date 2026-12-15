# THE BLACK RESIDENCE Guest Guide — 作業メモ

- 公開サイト: https://heartfelt-speculoos-7876e3.netlify.app/ （Netlify、publish = site/）。管理画面は /admin/
- `site/index.html` は単一ファイル（CSS・JSすべて inline）。データは `DATA` / `U` / `MENU` オブジェクト、画面は `V.xxx` 関数とハッシュルーティング（`render()`）。
- デザイン: 色はCSS変数（--bg --surface --ink --gold #8E7D24 等）、見出し Gilda Display、本文 Zen Kaku Gothic New。日英切替は `t({ja,en})`。ダークモード対応を崩さない。
- ワインは Google スプレッドシート「BR Wine 管理」＋ Apps Script（`google-apps-script/Code.gs`）から `config.js` の URL 経由で読み込む。Square トークンは Apps Script のスクリプトプロパティのみ。フロントに秘密情報を置かない。
- 共用iPad：宿泊者の名前・連絡先を localStorage に保存しない。
- 変更したら `cd test && node api.test.js && node ui.test.js` で確認し、スクリーンショット（test/shots）を目視確認してから push。
- Code.gs を変えた場合はオーナーに「貼り替え → デプロイを管理 → 新バージョン」を依頼する。
- オーナーはいずみさん（日本語でやりとり）。太字は控えめに。
- 宿泊者名簿（#register?code=予約コード）とレンタカー申込（#car）は Code.gs の register_ / carApply_ が受け付け、ワイン用とは別の非公開スプレッドシート「BR 宿泊者名簿」と非公開ドライブフォルダに保存する。画像を共有設定にしない。保管期限（名簿：チェックアウト+3年、レンタカー：返却+1年）は regCleanup が毎日削除。regDigest が毎朝、AirbnbのiCal（REG_ICAL_URLS）から7日以内の到着で未提出の予約をメールする。
