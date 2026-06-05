import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCategory, complianceBlock, resolveGeo } from './launchClassify.js';

test('classifyCategory — housing (house/home/apartment/rent)', () => {
  for (const k of ['Rent To Own Houses', 'Studio Apartments', 'Abandoned Houses', 'Rent To Own Home', 'Backyard Apartments'])
    assert.equal(classifyCategory(k), 'housing', k);
  // exceptions: housing grants / home loan route to housing, not credit
  assert.equal(classifyCategory('Housing Grants'), 'housing');
  assert.equal(classifyCategory('Home Loan Options'), 'housing');
});

test('classifyCategory — credit (grants/scholarships/loans)', () => {
  for (const k of ['Biology Scholarships', 'Business Grants', 'Single Mom Grants', 'Personal Loans', 'Dental Implant Grants'])
    assert.equal(classifyCategory(k), 'credit', k);
});

test('classifyCategory — employment (careers/jobs/training/visa/work)', () => {
  for (const k of ['Nursing Careers', 'Welding Training', 'Work Visa Sponsorship', 'Work In Spain As Construction', 'Working Abroad'])
    assert.equal(classifyCategory(k), 'employment', k);
  assert.equal(classifyCategory('Network Engineer'), 'none');   // "work" ≠ network
});

test('lawyer always overrides to No Special', () => {
  assert.equal(classifyCategory('Housing Lawyers Near Me'), 'none');
  assert.equal(classifyCategory('Personal Injury Lawyer'), 'none');
});

test('classifyCategory — none', () => {
  for (const k of ['2026 Hyundai Porter', 'Police Impound Suvs', 'Dental Implants'])
    assert.equal(classifyCategory(k), 'none', k);
});

test('complianceBlock — exact prohibited list, word-boundary', () => {
  assert.equal(complianceBlock('Free Government Phones'), 'free');
  assert.equal(complianceBlock('Best SUVs 2026'), 'best');
  assert.equal(complianceBlock('Costco Membership Deals'), 'deals'); // matches first hit in list order
  assert.ok(complianceBlock('Low Rent Apartments'));                 // "low rent"
  assert.ok(complianceBlock('Apply For Benefits'));                  // "apply"
  assert.equal(complianceBlock('Senior Living Communities'), null);  // allowed
  assert.equal(complianceBlock('Dental Implants'), null);
  assert.equal(complianceBlock('Costco Patio Furniture'), null);     // retailers/brands no longer banned
  assert.equal(complianceBlock('Amazon Warehouse Tour'), null);
});

test('complianceBlock — no mid-word false positives', () => {
  assert.equal(complianceBlock('Snowblower Reviews'), null);    // "now" ≠ snow
  assert.equal(complianceBlock('Laptop Deals'), 'deals');       // "top" ≠ laptop, but "deals" hits
  assert.equal(complianceBlock('Pineapple Recipes'), null);     // "apple" ≠ pineapple
  assert.equal(complianceBlock('Almost Famous'), null);         // "most" ≠ almost
});

test('resolveGeo — templates vs competitor', () => {
  assert.deepEqual(resolveGeo('t1en', ['US', 'DE']), ['US', 'AU', 'CA', 'GB']);
  assert.equal(resolveGeo('t1', []).length, 17);
  assert.deepEqual(resolveGeo('competitor', ['US', 'CA']), ['US', 'CA']);
});
