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
