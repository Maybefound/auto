/* 内置反馈问卷：无后端，生成可复制的反馈文本 */
const form = document.getElementById('surveyForm');
const errBox = document.getElementById('err');
const result = document.getElementById('result');
const output = document.getElementById('output');
const copyTip = document.getElementById('copyTip');

const QUESTIONS = [
  ['q2', '最常用的功能'],
  ['q3', '整体满意度'],
  ['q5', '遇到过的问题'],
  ['q7', '建议或问题'],
  ['q8', '联系方式']
];
const REQUIRED = ['q2', 'q3'];

function values(name) {
  return Array.from(form.querySelectorAll('[name="' + name + '"]:checked')).map(x => x.value);
}
function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

form.addEventListener('submit', async e => {
  e.preventDefault();
  errBox.textContent = '';
  const missing = REQUIRED.filter(n => !values(n).length);
  if (missing.length) {
    const names = Object.fromEntries(QUESTIONS);
    errBox.textContent = '请完成必答项：' + missing.map(n => names[n]).join('、');
    form.querySelector('[name="' + missing[0] + '"]').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  const lines = ['斗鱼荧光棒一键赠送 · 使用体验调查', '提交时间：' + stamp()];
  try { lines.push('插件版本：v' + chrome.runtime.getManifest().version); } catch (err) {}
  lines.push('');
  QUESTIONS.forEach(([n, title], i) => {
    let v;
    const el = form.elements[n];
    if (el && (el.tagName === 'TEXTAREA' || el.type === 'text')) v = (el.value || '').trim();
    else v = values(n).join('、');
    lines.push(`${i + 1}. ${title}：${v || '未填写'}`);
  });
  const text = lines.join('\n');
  output.value = text;
  result.classList.add('show');
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; } catch (err) {}
  copyTip.textContent = copied
    ? '已复制到剪贴板，直接粘贴发给作者即可。'
    : '自动复制未成功，请手动全选下方文本复制后发给作者。';
  result.scrollIntoView({ block: 'start', behavior: 'smooth' });
});

document.getElementById('btnReset').addEventListener('click', () => {
  form.reset();
  errBox.textContent = '';
  result.classList.remove('show');
  output.value = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
