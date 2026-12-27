// 「わが家について」：家族構成や食の好み。見直しと献立の両方で使い、家計簿の共有設定に保存する。
// このリポジトリは公開されているので、実際の家族の情報はコードに書かないこと。
const PLACEHOLDER = `例：
家族：夫婦、小学生の子ども1人、猫1匹
朝：パンとヨーグルトが多い
昼：平日は給食とお弁当
好きなおかず：カレー、焼き魚
苦手・アレルギー：なし`;

export function notesHtml(notes, esc) {
  return `
    <details class="card" id="homenotes" ${notes ? '' : 'open'}>
      <summary><b>🏠 わが家について</b>${notes ? '' : '<span class="badge">未入力</span>'}</summary>
      <p class="muted">家族構成、ふだんの食事、好きなおかず、苦手なものなど。「見直し」と「献立」の両方で使います。夫婦で共有されます。</p>
      <label class="field"><textarea id="notes" rows="8" maxlength="2000" aria-label="わが家について" placeholder="${esc(PLACEHOLDER)}">${esc(notes)}</textarea></label>
      <button class="btn secondary" id="savenotes">保存</button>
    </details>`;
}

export function bindNotes({ db, toast }) {
  document.getElementById('savenotes').onclick = async () => {
    try {
      await saveNotes(db);
      toast('保存しました');
    } catch (err) { toast(err.message, 4000); }
  };
}

// 入力欄の内容を保存して返す（変わっていなければ通信しない）
export async function saveNotes(db) {
  const text = document.getElementById('notes').value.trim();
  if (text !== ((await db.getSettings()).homeNotes || '')) {
    await db.updateSettings((s) => ({ ...s, homeNotes: text }));
  }
  return text;
}
