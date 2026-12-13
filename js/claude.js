// Claude API でレシート画像を読み取り、明細と分類を JSON で受け取る
import Anthropic from 'https://esm.sh/@anthropic-ai/sdk';
import { CATEGORY_NAMES, PAYMENT_METHOD_NAMES } from './categories.js';

const MODEL = 'claude-opus-5-5';

const SCHEMA = {
  type: 'object',
  properties: {
    is_receipt: { type: 'boolean', description: '画像がレシート・領収書なら true' },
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
  例: 野菜・肉・パン・調味料=食料品、お茶・ジュース・お菓子・ノンアルコール飲料=飲料・お菓子、ビール・発泡酒・チューハイ・ワイン・日本酒・焼酎・ウイスキーなどアルコール飲料=お酒、飲食店での食事=外食、洗剤・ティッシュ・文具=日用品、薬・化粧品=医療・美容。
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
- 文字がかすれて読めない部分は推測で埋め、note に一言書く。`;

export function hasApiKey() {
  return !!localStorage.getItem('anthropic_api_key');
}

function getClient() {
  const apiKey = localStorage.getItem('anthropic_api_key');
  if (!apiKey) throw new Error('APIキーが設定されていません。「設定」から登録してください。');
  // 個人用アプリとして、キーは自分のスマホのブラウザ内にだけ保存して直接呼び出す
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export async function analyzeReceipt(imageBlob) {
  const client = getClient();
  const data = await blobToBase64(imageBlob);

  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: SCHEMA },
      },
      system: SYSTEM,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: imageBlob.type || 'image/jpeg', data } },
            { type: 'text', text: 'このレシートを読み取ってください。' },
          ],
        },
      ],
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error('APIキーが正しくありません。「設定」で確認してください。');
    } else if (err instanceof Anthropic.RateLimitError) {
      throw new Error('利用上限に達しました。少し待ってから再度お試しください。');
    } else if (err instanceof Anthropic.APIStatusError) {
      throw new Error(`読み取りに失敗しました（${err.status}）: ${err.message}`);
    } else if (err instanceof Anthropic.APIConnectionError) {
      throw new Error('通信できませんでした。ネット接続を確認してください。');
    }
    throw err;
  }

  if (response.stop_reason === 'refusal') {
    throw new Error('この画像は読み取れませんでした。');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('レシートが長すぎて読み取りが途中で切れました。');
  }
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const result = JSON.parse(text);
  result.usage = response.usage;
  return result;
}
