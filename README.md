<img src="src-tauri/icons/128x128@2x.png" width="96" alt="Daken Trainer のアイコン">

# Daken Trainer

beatmania IIDXのスクラッチや鍵盤の練習をするための非公式ツールです。

コントローラの入力を数値やグラフで可視化します。Windows 向けです。

![アプリ全体の画面。5か所に番号つきの青枠が付いている](docs/images/overview.png)

1. モードの切り替えと、モードごとの設定
2. 入力した箇所の表示
3. 表示や音の設定
4. 入力の数値とグラフ
5. ボタンや軸の割り当て

## できること

練習の目的に合わせて、4つのモードを選べます。

- Free：自由に入力して数値を確認できます
- Challenge：制限時間内に何回入力できるかを数えます
- Constant：一定の間隔で入力し続ける練習ができます
- Sustain：一定以上の速度で入力し続ける練習ができます

![Constant モードで目標の回数を達成した画面](docs/images/constant.png)

## 入力表示欄の見方

画面の下の欄に、入力の数値とグラフが出ます。最後に入力したレーンが、自動で対象になります。

スクラッチの場合は、押しと引きそれぞれの平均間隔を見られます。

![スクラッチの入力表示欄。押しと引きの平均と、色の分かれたグラフ](docs/images/chart-scratch.png)

鍵盤の場合は、押している時間（ON）と離している時間（OFF）の平均を見られます。

![鍵盤の入力表示欄。ON と OFF の平均と、その内訳の線が入ったグラフ](docs/images/chart-key.png)

- 左側の「平均間隔」にカーソルを当てると、グラフに平均値の線が出ます。
- グラフにカーソルを当てると、その入力の数値がツールチップで出ます。

## 使い方

1. [Releases](https://github.com/MasaoBlue/daken-trainer/releases) ページから最新の `daken-trainer_*_x64.zip` をダウンロードし、任意の場所に解凍してください
2. `daken-trainer.exe` を実行してください
3. 右上の「キー設定」で、入力設定を行ってください

![キー設定の画面](docs/images/keyconfig.png)

## 設定ファイル

設定は `%APPDATA%\com.daken-trainer.app\config.json` に保存されます。

## 連絡先

不具合の報告や要望は、X の [@masaoblue](https://x.com/masaoblue) までお願いします。
