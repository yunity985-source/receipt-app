// レシート画像を Supabase の関数経由で Claude に送り、明細と分類を JSON で受け取る
import { supabase } from './supabase.js';
import { CATEGORY_NAMES, PAYMENT_METHOD_NAMES } from './categories.js';

const SCHEMA = {
  type: 'object',
  properties: {
    is_receipt: { type: 'boolean', description: '画像がレシート・領収書、または Amazon などネット通販の注文詳細・領収書の画面なら true' },
    store: { type: 'string', description: '店名。不明なら空文字' },
    date: { type: 'string', description: '購入日 YYYY-MM-DD。不明なら空文字' },
    time: { type: 'string', description: '購入時刻 HH:MM。不明なら空文字' },
    total: { type: 'integer', description: '支払った合計金額（税込、円）' },
    tax: { type: 'integer', description: '消費税額の合計（円）。不明なら 0' },
    payment_method: { type: 'string', enum: PAYMENT_METHOD_NAMES, description: '支払方法の種類' },
    payment_detail: {
      type: 'string',
      description: '支払方法の詳細（カードブランドと下4桁、電子マネーやQR決済のサービス名など）。わからなければ空文字',
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '品名（略称はわかる範囲で読みやすく補ってよい）' },
          quantity: { type: 'integer' },
          price: { type: 'integer', description: 'この行の金額（数量×単価、円）。値引き行は負の数' },
          category: { type: 'string', enum: CATEGORY_NAMES },
        },
        required: ['name', 'quantity', 'price', 'category'],
        additionalProperties: false,
      },
    },
    note: { type: 'string', description: '読み取れなかった箇所など、利用者への短い注意。なければ空文字' },
  },
  required: ['is_receipt', 'store', 'date', 'time', 'total', 'tax', 'payment_method', 'payment_detail', 'items', 'note'],
  additionalProperties: false,
};

const SYSTEM = `あなたは日本のレシートを読み取る担当です。画像のレシートから店名・日付・明細・合計を正確に抽出してください。
- 金額は円の整数。「¥」「,」は除く。
- 明細の price は行の金額（数量×単価）。値引き・割引・クーポンは負の金額の独立した行にし、category は値引き対象の品目と同じにする。
- 小計・合計・税・お預り・お釣り・ポイントの行は items に入れない。
- total は実際に支払った税込合計。
- category は次から最も近いものを選ぶ: ${CATEGORY_NAMES.join('、')}。
  例: 野菜・肉・パン・調味料=食料品、お茶・ジュース・お菓子・ノンアルコール飲料=飲料・お菓子、ビール・発泡酒・チューハイ・ワイン・日本酒・焼酎・ウイスキーなどアルコール飲料=お酒（「-196（イチキューロク）」「つぶの革命」「氷結」「ほろよい」「檸檬堂」など缶チューハイの商品名もお酒。レシートでは「196バレオレンジR」のように略されることがある）、飲食店での食事=外食、洗剤・ティッシュ・文具=日用品、犬や猫のフード・おやつ・ペットシーツ・ペット用品・動物病院・トリミング=ペット（食料品や日用品、医療・美容にしない）、薬・化粧品=医療・美容。
- payment_method はレシートの手がかりから判別する:
  - 現金: 「お預り」「お釣り」「現金」の記載
  - クレジットカード: 「クレジット」「カード」「VISA」「Mastercard」「JCB」「AMEX」、伏字のカード番号（****1234）、「承認番号」「売上票」、カードのタッチ決済
  - 電子マネー: Suica・PASMOなど交通系IC、WAON、nanaco、楽天Edy、iD、QUICPay
  - AEON Pay: 「AEON Pay」「イオンペイ」の記載。QRコード決済ではなく必ずこちらにする。payment_detail は、カード払いの記載がなければ「チャージ払い」とする（WAON は AEON Pay ではなく電子マネー）
  - QRコード決済: PayPay、楽天ペイ、d払い、au PAY、メルペイ など（AEON Pay 以外）
  - デビットカード: 「デビット」の記載
  - その他: 商品券・ギフトカード・ポイント全額払いなど
  - 不明: 手がかりがない
  複数の方法で支払った場合は金額が大きい方を選び、payment_detail に内訳を書く。
  payment_detail にはカードブランドと下4桁（例: VISA ****1234）やサービス名（例: PayPay、Suica）を書く。カード番号の全桁は書かない。
- 文字がかすれて読めない部分は推測で埋め、note に一言書く。

## Amazon などネット通販の画面（スクリーンショット）の場合
- 注文詳細・領収書の画面を、紙のレシートと同じように読み取る。is_receipt は true。
- 画像が複数あるときは、1つの注文の画面を上から順に分けて撮ったもの。スクロールの都合で前の画像と同じ部分が重なって写っていることがあるので、同じ商品・同じ行を二重に数えない。
- store は「Amazon」とする（マーケットプレイスの出品者名は入れない）。楽天市場などほかの通販はそのサービス名。
- date は注文日。time は画面に注文時刻がなければ空文字。
- items は商品ごとに、price＝価格×数量。配送料・手数料は「配送料」などの行にして category は「その他」。クーポン・プロモーション割引は負の金額の行にする。
- total は「ご請求額」（ポイントやギフトカード利用分を引いた、実際に支払う額）。「注文合計」と「ご請求額」が違うときはご請求額を使う。
- Amazonポイント・ギフトカードの利用分は items に入れず、payment_detail に書き添える（例: VISA ****1234（Amazonポイント 300pt 利用））。
- tax は画面に消費税の記載があればその額、なければ 0。
- payment_method の判別:
  - 「Visa」「Mastercard」「JCB」「末尾 1234」などのカード → クレジットカード（payment_detail にブランドと下4桁）
  - Amazonギフトカード・Amazonポイントだけで支払い → その他
  - 代金引換・コンビニ払い・ATM払い → 現金
  - PayPay・d払い・メルペイ・au PAY など → QRコード決済
  - あと払い（ペイディ）→ その他
- 注文履歴の一覧画面のように複数の注文が写っていて金額がはっきりしない場合は、いちばん上の注文だけを読み取り、note に「注文の詳細画面で取り込むと正確です」と書く。`;

// Claude API キーはサーバー（Supabase の関数）側にあるので、ログインしていれば読み取れる
export function hasApiKey() {
  return true;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// つないで保存した画像を、元のスクリーンショットごとの区切りで切り分ける（読み取り精度のため）
async function splitImage(blob, parts) {
  const bmp = await createImageBitmap(blob);
  const k = bmp.height / parts.reduce((s, h) => s + h, 0); // 保存時に縮小されていても比率で合わせる
  const out = [];
  let y = 0;
  for (const h of parts) {
    const ph = Math.round(h * k);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = ph;
    canvas.getContext('2d').drawImage(bmp, 0, y, bmp.width, ph, 0, 0, bmp.width, ph);
    out.push(await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9)));
    y += ph;
  }
  bmp.close?.();
  return out;
}

// 文章だけの相談（家計見直し・献立）。schema の形の JSON を返す
export async function askClaude({ system, schema, prompt }) {
  const { data: res, error } = await supabase.functions.invoke('analyze-receipt', { body: { system, schema, prompt } });
  if (error) {
    let msg = '';
    try { msg = (await error.context?.json())?.error; } catch {}
    if (error.context?.status === 400) msg = 'この機能を使うには、Supabase の関数（analyze-receipt）の更新が必要です。';
    if ([504, 546].includes(error.context?.status)) msg = '時間がかかりすぎて中断されました。もう一度お試しください。';
    if (error.name === 'FunctionsFetchError') msg ||= '通信できませんでした。画面を開いたまま、もう一度お試しください。';
    throw new Error(msg || '相談に失敗しました：' + error.message);
  }
  if (res.stop_reason === 'refusal') throw new Error('この内容には回答できませんでした。');
  if (res.stop_reason === 'max_tokens') throw new Error('回答が長すぎて途中で切れました。もう一度お試しください。');
  return JSON.parse(res.text);
}

export async function analyzeReceipt(imageBlob, parts) {
  const blobs = parts?.length > 1 ? await splitImage(imageBlob, parts) : [imageBlob];
  const images = await Promise.all(blobs.map(async (b) => ({ media_type: b.type || 'image/jpeg', data: await blobToBase64(b) })));
  // 1枚のときは従来どおり image で送る（関数が古いままでも動く）
  const body = images.length === 1
    ? { system: SYSTEM, schema: SCHEMA, image: images[0] }
    : { system: SYSTEM, schema: SCHEMA, images };
  const { data: res, error } = await supabase.functions.invoke('analyze-receipt', { body });
  if (error) {
    let msg = '';
    try { msg = (await error.context?.json())?.error; } catch {}
    if (images.length > 1 && error.context?.status === 400) {
      msg = '複数枚の読み取りには、Supabase の関数（analyze-receipt）の更新が必要です。';
    }
    if (error.name === 'FunctionsFetchError') msg ||= '通信できませんでした。ネット接続を確認してください。';
    throw new Error(msg || '読み取りに失敗しました：' + error.message);
  }
  if (res.stop_reason === 'refusal') throw new Error('この画像は読み取れませんでした。');
  if (res.stop_reason === 'max_tokens') throw new Error('レシートが長すぎて読み取りが途中で切れました。');
  const result = JSON.parse(res.text);
  result.usage = res.usage;
  return result;
}
