import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCategory, complianceBlock, resolveGeo, normalizeMainKeyword } from './launchClassify.js';

test('jobs -> careers in main keyword (not deleted)', () => {
  assert.equal(normalizeMainKeyword('Remote Jobs Near You'), 'Remote Careers Near You');
  assert.equal(normalizeMainKeyword('Nursing Job'), 'Nursing Career');
  assert.equal(normalizeMainKeyword('Police Impound Suvs'), 'Police Impound Suvs'); // unchanged
  assert.equal(complianceBlock('Construction Jobs'), null);        // jobs no longer auto-deleted
  assert.equal(classifyCategory('Construction Careers'), 'employment');
});

test('classifyCategory — housing (house/apartment/housing words)', () => {
  for (const k of ['Rent To Own Houses', 'Studio Apartments', 'Abandoned Houses', 'Backyard Apartments',
    'Cheap Apartments', 'Housing Assistance Grants', 'Housing Grants', 'Affordable Housing Programs'])
    assert.equal(classifyCategory(k), 'housing', k);
});

test('classifyCategory — credit (scholarship/loan/grant/rent-to-own/lease/pay/funding/trial)', () => {
  for (const k of ['Biology Scholarships', 'Business Grants', 'Personal Loans', 'Rent To Own Furniture',
    'Lease To Own Cars', 'Clinical Trials', 'Pay Monthly Phones', 'Business Funding',
    'Home Loan Options', 'Reverse Mortgage 2026', 'Mortgage Relief Programs'])
    assert.equal(classifyCategory(k), 'credit', k);
});

test('housing word beats credit (Rent To Own House -> housing)', () => {
  assert.equal(classifyCategory('Rent To Own House'), 'housing');     // house wins over "rent to own"
  assert.equal(classifyCategory('Rent To Own Motorcycle'), 'credit'); // no house -> credit
});

test('Grants + housing word -> housing (line 5)', () => {
  assert.equal(classifyCategory('House Grants'), 'housing');
  assert.equal(classifyCategory('Apartment Renovation Grants'), 'housing');
  assert.equal(classifyCategory('Business Grants'), 'credit');        // no house word -> credit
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
  for (const k of ['2026 Hyundai Porter', 'Police Impound Suvs', 'Dental Implants', 'Travel Guide 2026'])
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
