const key = 'trips';
const tripId = window.location.pathname.split('/')[2];

// Get any existing stored trips
const existing = window.localStorage.getItem(key);
const ids = existing ? existing.split(',') : [];

// Remove this trip if it already exists so we can add it as the most recent
const existingIndex = ids.indexOf(tripId);
if (existingIndex > -1) ids.splice(existingIndex, 1);

window.localStorage.setItem(key, [tripId, ...ids].join(','));
