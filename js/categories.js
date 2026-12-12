// 購入品目の分類。色はグラフ用。
export const CATEGORIES = [
  { name: '食料品', color: '#2a9d8f' },
  { name: '飲料・お菓子', color: '#8ab17d' },
  { name: '外食', color: '#e9c46a' },
  { name: '日用品', color: '#f4a261' },
  { name: '医療・美容', color: '#e76f51' },
  { name: '衣類', color: '#9c6644' },
  { name: '趣味・娯楽', color: '#7b6cd9' },
  { name: '交通', color: '#3a86ff' },
  { name: '家電・家具', color: '#5c677d' },
  { name: 'その他', color: '#adb5bd' },
];

export const CATEGORY_NAMES = CATEGORIES.map((c) => c.name);

export function categoryColor(name) {
  return (CATEGORIES.find((c) => c.name === name) || CATEGORIES.at(-1)).color;
}
