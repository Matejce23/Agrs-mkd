import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCategory, complianceBlock, resolveGeo, normalizeMainKeyword, cleanMainKeyword } from './launchClassify.js';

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

test('classifyCategory — credit (financing / finance / payments / payment plans)', () => {
  for (const k of ['dump trailer financing options', 'skid steer financing plans', 'camper van finance plans',
    'atv financing plans', 'utility trailer monthly payments', 'hot tub payment plans',
    'storage shed payment plans', 'shipping container home financing', 'formation cariste financement',
    'car finance', 'financed equipment guide'])
    assert.equal(classifyCategory(k), 'credit', k);
});

test('financ-/payment additions do not over-match unrelated keywords', () => {
  // "installation" must not trip "installment"; these stay No special.
  for (const k of ['walk in tub installation options', 'artificial grass installation guide',
    'ducted air conditioning installation', 'home battery storage guide', 'Police Impound Suvs'])
    assert.equal(classifyCategory(k), 'none', k);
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

test('cleanMainKeyword — strips junk tokens (whole word, any case)', () => {
  assert.equal(cleanMainKeyword('Vev Police Impound Suvs'), 'Police Impound Suvs');
  assert.equal(cleanMainKeyword('Dental Implants p2c crp'), 'Dental Implants');
  assert.equal(cleanMainKeyword('Cars ES DE FR'), 'Cars');
  assert.equal(cleanMainKeyword('Check Cheap Flights en'), 'Cheap Flights');
  assert.equal(cleanMainKeyword('Apartments blge1315 a29t'), 'Apartments');
  // junk only as whole words — does not gut real words containing them
  assert.equal(cleanMainKeyword('Member Services'), 'Member Services');   // 'm' ≠ Member
  assert.equal(cleanMainKeyword('Engineering Degrees'), 'Engineering Degrees'); // 'en' ≠ Engineering
});

test('cleanMainKeyword — drops multi-digit numbers except 2026', () => {
  assert.equal(cleanMainKeyword('Hyundai Porter 012434'), 'Hyundai Porter');
  assert.equal(cleanMainKeyword('Reverse Mortgage 2025 Rates'), 'Reverse Mortgage Rates');
  assert.equal(cleanMainKeyword('Travel Guide 2026'), 'Travel Guide 2026');     // 2026 kept
  assert.equal(cleanMainKeyword('Top 5 Cars 1315'), 'Top 5 Cars');               // single digit kept, 1315 dropped
});

test('resolveGeo — templates vs competitor', () => {
  assert.deepEqual(resolveGeo('t1en', ['US', 'DE']), ['US', 'AU', 'CA', 'GB']);
  assert.equal(resolveGeo('t1', []).length, 17);
  assert.deepEqual(resolveGeo('competitor', ['US', 'CA']), ['US', 'CA']);
});

test('government -> Credit (housing and lawyer rules still win)', async () => {
  const { classifyCategory } = await import('./launchClassify.js');
  assert.equal(classifyCategory('Government Grants For Seniors'), 'credit');
  assert.equal(classifyCategory('Government Phones For Seniors'), 'credit');
  assert.equal(classifyCategory('Governments Benefits 2026'), 'credit');
  assert.equal(classifyCategory('Government Housing Programs'), 'housing');
  assert.equal(classifyCategory('Government Lawyers'), 'none');
  assert.equal(classifyCategory('governance software'), 'none');
});
