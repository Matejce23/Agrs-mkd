import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokens, score, pickBestArticle, languageParts } from './articleMatch.js';

test('tokens drop stopwords and 1-char noise', () => {
  assert.deepEqual(tokens('Foldable Mobility Devices'), ['foldable', 'mobility', 'devices']);
  assert.deepEqual(tokens('Foldable Mobility Devices en'), ['foldable', 'mobility', 'devices']); // 'en' is a stopword
  assert.deepEqual(tokens('foldable-mobility-devices-gwi-e9862f'), ['foldable', 'mobility', 'devices', 'gwi', 'e9862f']);
});

test('score = coverage of campaign keyword by article keyword', () => {
  assert.equal(score('Foldable Mobility Devices', 'Foldable Mobility Devices gwi'), 1);   // all 3 covered
  assert.equal(score('Foldable Modern Mobility Devices', 'Foldable Devices Help Retirees Mobility'), 0.75); // 3/4
  assert.equal(score('Police Impound Suvs', 'Cheap Sedans'), 0);
});

test('pickBestArticle: highest coverage, ties to shorter keyword, else relevance top', () => {
  const arts = [
    { articleId: 'A', headline: 'A', mainKeyword: 'foldable mobility scooters guide review extra' },
    { articleId: 'B', headline: 'B', mainKeyword: 'Foldable Mobility Devices gwi' },  // 3/3 cover, shorter
    { articleId: 'C', headline: 'C', mainKeyword: 'something unrelated' },
  ];
  assert.equal(pickBestArticle('Foldable Mobility Devices', arts).articleId, 'B');
  // no overlap at all -> first (API relevance order)
  const none = [{ articleId: 'X', headline: 'X', mainKeyword: 'totally other' }, { articleId: 'Y', headline: 'Y', mainKeyword: 'nope' }];
  assert.equal(pickBestArticle('Police Impound Suvs', none).articleId, 'X');
  assert.equal(pickBestArticle('whatever', []), null);
});

test('languageParts splits long form and maps bare codes', () => {
  assert.deepEqual(languageParts('English - en'), { searchLang: 'English', shortLang: 'en' });
  assert.deepEqual(languageParts('Spanish - es'), { searchLang: 'Spanish', shortLang: 'es' });
  assert.deepEqual(languageParts('EN'), { searchLang: 'English', shortLang: 'en' });
});
