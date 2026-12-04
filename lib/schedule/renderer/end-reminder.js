const params = new URLSearchParams(location.search);
const title = params.get('title') || '日程';
const start = params.get('start') || '';
const end = params.get('end') || '';
const kind = params.get('kind') || 'end';

function minutes(value) {
  const [h, m] = String(value || '0:0').split(':').map(Number);
  return h * 60 + m;
}

const total = Math.max(1, minutes(end) - minutes(start));
const hours = Math.floor(total / 60);
const mins = total % 60;
const durationText = hours
  ? `${hours} 小时${mins ? ` ${mins} 分钟` : ''}`
  : `${mins} 分钟`;

if (kind === 'mid') {
  document.getElementById('headline').textContent = '休息一下';
  document.getElementById('message').textContent =
    'kzA，你已经连续进行了 1 小时 30 分钟，起来活动一下。';
} else {
  document.getElementById('headline').textContent = '该休息了';
  document.getElementById('message').textContent = `kzA，你已经专注 ${durationText}，该休息了。`;
}
document.getElementById('eventTitle').textContent = `「${title}」`;
document.getElementById('eventTime').textContent = `${start} - ${end}`;

function close() {
  if (window.endReminder) window.endReminder.close();
}

document.getElementById('dismissBtn').addEventListener('click', close);
document.getElementById('scrim').addEventListener('click', (event) => {
  if (event.target.id === 'scrim') close();
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' || event.key === 'Enter') close();
});
