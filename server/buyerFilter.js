// Restrict a campaign list to the logged-in buyer's OWN campaigns by matching the buyer-code tag baked
// into the campaign name (e.g. "us-en-mm-rsoc-fb-mat-…" → buyer "mat"). Needed because some buyers (e.g.
// an all-access token) can see EVERY buyer's campaigns via the API — the API call is unchanged; we just
// filter the rows before they reach the dashboard.
//
// Safety: if the buyer has no code, or NOTHING matches (a buyer whose names don't follow the fb-<code>
// convention), the full list is returned rather than hiding everything.

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Does this campaign name carry the "fb-<buyerCode>" tag? Hyphen/boundary-delimited so "fb-ap" doesn't
// match "fb-apex". Case-insensitive.
export function nameOwnedBy(name, buyerCode) {
  const code = String(buyerCode || '').trim().toLowerCase();
  if (!code) return true;
  return new RegExp(`(^|[^a-z0-9])fb-${esc(code)}([^a-z0-9]|$)`, 'i').test(String(name || ''));
}

// Keep only rows whose name is tagged with the buyer's code. `nameOf` extracts the campaign name.
export function filterOwnCampaigns(rows, buyerCode, nameOf = (r) => r?.name) {
  const list = Array.isArray(rows) ? rows : [];
  const code = String(buyerCode || '').trim();
  if (!code) return list;
  const kept = list.filter((r) => nameOwnedBy(nameOf(r), code));
  return kept.length ? kept : list;   // never hide everything if the naming convention doesn't match
}
