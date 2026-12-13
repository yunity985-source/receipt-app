// 見た目（スキン）の切り替え。選んだスキンは端末ごとに保存する（夫婦で別々に選べる）
export const SKINS = [
  { id: 'normal',  name: '通常',       desc: 'すっきりしたグリーン',         bar: '#1f7a6d', colors: ['#1f7a6d', '#e3f1ee', '#f5f6f4'] },
  { id: 'cute',    name: 'ゆめかわ',   desc: 'ピンクとラベンダーのかわいい系', bar: '#f48fb1', colors: ['#f06292', '#c9a7f5', '#fff0f6'] },
  { id: 'natural', name: 'ナチュラル', desc: 'あたたかい生成り色、文字は大きめ', bar: '#b5653f', colors: ['#b5653f', '#7d8b4e', '#faf5ec'] },
  { id: 'cool',    name: 'クール',     desc: 'ダークにネオンのシャープ系',    bar: '#0e1116', colors: ['#00d1c1', '#ff9f1c', '#0e1116'] },
  { id: 'wa',      name: '和モダン',   desc: '藍色と朱色の落ち着いた和風',    bar: '#22335c', colors: ['#22335c', '#c8402f', '#f4f1e8'] },
];

const KEY = 'skin';

export function currentSkin() {
  const id = localStorage.getItem(KEY);
  return SKINS.find((s) => s.id === id) || SKINS[0];
}

export function applySkin(id) {
  const skin = SKINS.find((s) => s.id === id) || SKINS[0];
  localStorage.setItem(KEY, skin.id);
  document.documentElement.dataset.skin = skin.id;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', skin.bar);
  return skin;
}
