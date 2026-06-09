// Country code -> display name for the Custom geo builder. Covers every code that
// appears across the fixed geo templates (served by /api/launch/options).
export const COUNTRY_NAMES = {
  AD: 'Andorra', AE: 'United Arab Emirates', AL: 'Albania', AM: 'Armenia', AO: 'Angola', AR: 'Argentina',
  AT: 'Austria', AU: 'Australia', AW: 'Aruba', AZ: 'Azerbaijan', BA: 'Bosnia and Herzegovina',
  BB: 'Barbados', BD: 'Bangladesh', BE: 'Belgium', BG: 'Bulgaria', BH: 'Bahrain', BI: 'Burundi',
  BJ: 'Benin', BN: 'Brunei', BO: 'Bolivia', BR: 'Brazil', BS: 'Bahamas', BW: 'Botswana', CA: 'Canada',
  CD: 'DR Congo', CF: 'Central African Republic', CG: 'Congo', CH: 'Switzerland', CI: "Cote d'Ivoire",
  CL: 'Chile', CM: 'Cameroon', CO: 'Colombia', CR: 'Costa Rica', CW: 'Curacao', CY: 'Cyprus',
  CZ: 'Czechia', DE: 'Germany', DJ: 'Djibouti', DK: 'Denmark', DO: 'Dominican Republic', DZ: 'Algeria',
  EC: 'Ecuador', EE: 'Estonia', EG: 'Egypt', ER: 'Eritrea', ES: 'Spain', ET: 'Ethiopia', FI: 'Finland',
  FJ: 'Fiji', FR: 'France', GA: 'Gabon', GB: 'United Kingdom', GE: 'Georgia', GH: 'Ghana',
  GM: 'Gambia', GN: 'Guinea', GQ: 'Equatorial Guinea', GR: 'Greece', GT: 'Guatemala', GY: 'Guyana',
  HK: 'Hong Kong', HN: 'Honduras', HR: 'Croatia', HT: 'Haiti', HU: 'Hungary', IE: 'Ireland',
  IL: 'Israel', IN: 'India', IQ: 'Iraq', IS: 'Iceland', IT: 'Italy', JM: 'Jamaica', JO: 'Jordan',
  JP: 'Japan', KE: 'Kenya', KG: 'Kyrgyzstan', KH: 'Cambodia', KW: 'Kuwait', KZ: 'Kazakhstan',
  LA: 'Laos', LB: 'Lebanon', LI: 'Liechtenstein', LK: 'Sri Lanka', LR: 'Liberia', LS: 'Lesotho',
  LT: 'Lithuania', LU: 'Luxembourg', LV: 'Latvia', LY: 'Libya', MA: 'Morocco', MC: 'Monaco',
  MD: 'Moldova', ME: 'Montenegro', MG: 'Madagascar', MK: 'North Macedonia', ML: 'Mali', MM: 'Myanmar',
  MN: 'Mongolia', MR: 'Mauritania', MT: 'Malta', MU: 'Mauritius', MV: 'Maldives', MW: 'Malawi',
  MX: 'Mexico', MY: 'Malaysia', MZ: 'Mozambique', NA: 'Namibia', NE: 'Niger', NG: 'Nigeria',
  NI: 'Nicaragua', NL: 'Netherlands', NO: 'Norway', NP: 'Nepal', NZ: 'New Zealand', OM: 'Oman',
  PA: 'Panama', PE: 'Peru', PG: 'Papua New Guinea', PH: 'Philippines', PK: 'Pakistan', PL: 'Poland',
  PR: 'Puerto Rico', PT: 'Portugal', PY: 'Paraguay', QA: 'Qatar', RO: 'Romania', RS: 'Serbia',
  RW: 'Rwanda', SA: 'Saudi Arabia', SE: 'Sweden', SI: 'Slovenia', SK: 'Slovakia', SL: 'Sierra Leone',
  SN: 'Senegal', SR: 'Suriname', SV: 'El Salvador', TD: 'Chad', TG: 'Togo', TJ: 'Tajikistan',
  TM: 'Turkmenistan', TN: 'Tunisia', TR: 'Turkey', TT: 'Trinidad and Tobago', TZ: 'Tanzania',
  UA: 'Ukraine', UG: 'Uganda', US: 'United States', UY: 'Uruguay', UZ: 'Uzbekistan', VE: 'Venezuela',
  VN: 'Vietnam', ZA: 'South Africa', ZM: 'Zambia', ZW: 'Zimbabwe',
};

export const countryName = (code) => COUNTRY_NAMES[code] || code;

// Friendly labels for the fixed templates (keys must match GEO_TEMPLATES on the server).
export const GEO_TEMPLATE_LABELS = {
  t1en: 'Tier 1 English',
  t1: 'Tier 1',
  t1t2eu: 'Tier 1 + Tier 2 + Europe',
  worldwide: 'Worldwide',
  worldwideEs: 'Worldwide (Spanish)',
  t2: 'Tier 2',
  europe: 'Europe',
  t1fr: 'Tier 1 (French)',
  t1de: 'Tier 1 (German)',
  t1nl: 'Tier 1 (Dutch)',
  latam: 'LATAM',
};
