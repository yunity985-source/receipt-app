// 購入品目の分類。色はグラフ用。
export const CATEGORIES = [
  { name: '食料品', color: '#2a9d8f' },
  { name: '飲料・お菓子', color: '#8ab17d' },
  { name: 'お酒', color: '#c9184a' },
  { name: '外食', color: '#e9c46a' },
  { name: '日用品', color: '#f4a261' },
  { name: 'ペット', color: '#f15bb5' },
  { name: '医療・美容', color: '#e76f51' },
  { name: '衣類', color: '#9c6644' },
  { name: '趣味・娯楽', color: '#7b6cd9' },
  { name: '交通', color: '#3a86ff' },
  { name: '家電・家具', color: '#5c677d' },
  { name: 'その他', color: '#adb5bd' },
];

export const CATEGORY_NAMES = CATEGORIES.map((c) => c.name);

// 品名からお酒かどうかを推測する（「お酒」分類を追加する前のデータの振り分け用）
const ALCOHOL = /ビール|発泡酒|新ジャンル|第[3三]のビール|ﾋﾞｰﾙ|チューハイ|酎ハイ|ﾁｭｰﾊｲ|サワー|ハイボール|ワイン|日本酒|清酒|純米|吟醸|焼酎|泡盛|ウイスキー|ウィスキー|ブランデー|(?<!ニン)ジン(?!ジャー)|ウォッカ|ラム酒|テキーラ|梅酒|果実酒|リキュール|マッコリ|紹興酒|どぶろく|スーパードライ|一番搾り|黒ラベル|プレモル|プレミアムモルツ|ヱビス|エビス|金麦|のどごし|本麒麟|氷結|ほろよい|檸檬堂|ストロングゼロ|(?<!\d)-?196(?![\d円gmkL個本枚%])|つぶの革命|本搾り|こだわり酒場|贅沢搾り|ザ・ストロング|タカラcan|麦とホップ|クリアアサヒ|淡麗|晴れ風|ラガー|アサヒ生|サントリー生|ジムビーム|翠ジン|角瓶|トリス|ブラックニッカ|鬼ころし|鏡月|いいちこ|黒霧島|宝焼酎/;
const NON_ALCOHOL = /ノンアル|アルコールフリー|ALC\.?0|0\.00%|オールフリー|ゼロイチ/i;
export function looksLikeAlcohol(name) {
  const n = String(name || '').normalize('NFKC');
  return ALCOHOL.test(n) && !NON_ALCOHOL.test(n);
}

// 品名からペット用品かどうかを推測する（ホットドッグ・ペットボトルなどは除く）
const PET = /ドッグ(?:フード|ラン)|キャットフード|(?<!カー|トラン|パ)ペット(?!ボトル|茶|飲料|コーヒー|水)|犬用|愛犬|成犬|幼犬|柴犬|猫用|愛猫|成猫|子猫|猫砂|動物病院|トリミング|フィラリア|狂犬病|デンタルガム|ちゅ[〜~ー]る|ペディグリー|サイエンス・?ダイエット|ロイヤルカナン|アイムス|ユーカヌバ|いなばわんわん|デオシート|銀のスプーン|モンプチ/i;
export function looksLikePet(name) {
  return PET.test(String(name || '').normalize('NFKC'));
}

// 支払方法の種類
export const PAYMENT_METHODS = [
  { name: '現金', icon: '💴', color: '#2a9d8f' },
  { name: 'クレジットカード', icon: '💳', color: '#3a86ff' },
  { name: '電子マネー', icon: '📶', color: '#e9c46a' },
  { name: 'QRコード決済', icon: '📱', color: '#e76f51' },
  { name: 'AEON Pay', icon: '🟣', color: '#b5179e' },
  { name: 'デビットカード', icon: '🏦', color: '#7b6cd9' },
  { name: 'その他', icon: '🧾', color: '#9c6644' },
  { name: '不明', icon: '❔', color: '#adb5bd' },
];
export const PAYMENT_METHOD_NAMES = PAYMENT_METHODS.map((p) => p.name);

export function paymentInfo(name) {
  return PAYMENT_METHODS.find((p) => p.name === name) || PAYMENT_METHODS.at(-1);
}

export const AEON_PAY = /AEON\s?Pay|イオンペイ/i;

// 支払方法の種類がないレシート（以前のデータ）は、支払方法の文字から推測する
export function guessPaymentMethod(text) {
  const t = String(text || '');
  if (!t) return '不明';
  if (/現金/.test(t)) return '現金';
  if (/デビット/i.test(t)) return 'デビットカード';
  if (AEON_PAY.test(t)) return 'AEON Pay';
  if (/PayPay|楽天ペイ|d払い|au\s?PAY|メルペイ|LINE\s?Pay|QR|バーコード/i.test(t)) return 'QRコード決済';
  if (/Suica|PASMO|ICOCA|WAON|nanaco|Edy|\biD\b|QUICPay|交通系|電子マネー/.test(t)) return '電子マネー';
  if (/クレジット|カード|VISA|Master|JCB|AMEX|American|Diners|クレカ/i.test(t)) return 'クレジットカード';
  return 'その他';
}

export function categoryColor(name) {
  return (CATEGORIES.find((c) => c.name === name) || CATEGORIES.at(-1)).color;
}
