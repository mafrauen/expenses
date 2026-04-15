// ---- Store this trip ID in localStorage

const tripsKey = 'trips';
const tripId = window.location.pathname.split('/')[2];

// Get any existing stored trips
const existing = window.localStorage.getItem(tripsKey);
const ids = existing ? existing.split(',') : [];

// Remove this trip if it already exists so we can add it as the most recent
const existingIndex = ids.indexOf(tripId);
if (existingIndex > -1) ids.splice(existingIndex, 1);

window.localStorage.setItem(tripsKey, [tripId, ...ids].join(','));

// ---- Save the most recent expense buyer in localStorage

const lastPaidKey = `trip:${tripId}:paidBy`;
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'add-expense-form') {
    return;
  }
  const paidBy = new FormData(e.target).get('paid_by');
  window.localStorage.setItem(lastPaidKey, paidBy);
});

function restorePaidBy() {
  const select = document.querySelector('select[name="paid_by"]');
  if (!select) return;
  const saved = localStorage.getItem(lastPaidKey);
  if (saved) select.value = saved;
}

document.addEventListener('DOMContentLoaded', () => {
  restorePaidBy(); // initial page load
});
document.addEventListener('htmx:afterSwap', (e) => {
  if (e.detail.target.id === 'recent-expenses') restorePaidBy();
});

// ---- Custom split running total

function updateShareTotal(form) {
  const shareInputs = form.querySelectorAll('input[name^="share_"]');
  if (!shareInputs.length) return;
  const total = Array.from(shareInputs).reduce((sum, input) => sum + (parseFloat(input.value) || 0), 0);
  const amount = parseFloat(form.querySelector('input[name="amount"]')?.value) || 0;
  const display = form.querySelector('.share-total');
  if (!display) return;
  display.textContent = `${total.toFixed(2)} / ${amount.toFixed(2)}`;
  display.classList.toggle('match', amount > 0 && Math.abs(total - amount) < 0.01);
}

document.addEventListener('input', (e) => {
  if (e.target.name?.startsWith('share_') || e.target.name === 'amount') {
    updateShareTotal(e.target.closest('form'));
  }
});
