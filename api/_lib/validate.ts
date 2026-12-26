import { PRODUCTS, type Bureau } from './config.js';
import { HttpError } from './http.js';

const NAME_RE = /^[A-Za-z][A-Za-z .'-]{1,78}[A-Za-z.]$/;
// One part of the name, the first name or the last name (surname), as on the PAN card: letters, spaces and . ' -,
// 1 to 39 characters, so "first last" stays within the 80 characters both bureaus accept. The bureau calls check again.
export const NAME_PART_RE = /^[A-Za-z](?:[A-Za-z .'-]{0,37}[A-Za-z.])?$/;
// 4th character "P" marks an individual's PAN; credit reports here are for individuals only.
const PAN_RE = /^[A-Z]{3}P[A-Z][0-9]{4}[A-Z]$/;
const PHONE_RE = /^[6-9][0-9]{9}$/;

// consentFor: 'self' = the buyer's own report; 'client' = a logged-in DSA/connector ordering for a customer who gave them consent
export type ConsentFor = 'self' | 'client';
// referralCode: a friend's code (SC + 6 letters/digits), or null; useWallet: pay Rs 50 of the report from the buyer's wallet
// firstName / lastName: the two name fields of the order form, sent to the bureaus exactly as entered; null when an
// older page sent one full name. name is always the full name shown to the customer and saved ("first last").
export type OrderInput = { bureau: Bureau; name: string; firstName: string | null; lastName: string | null; pan: string; phone: string; gender: string | null; followup: boolean; consentFor: ConsentFor; referralCode: string | null; useWallet: boolean };
const REFERRAL_CODE_RE = /^SC[A-HJ-NP-Z2-9]{6}$/;

export function validateOrderInput(body: Record<string, unknown>): OrderInput {
  const fields: Record<string, string> = {};
  const bureau = typeof body.bureau === 'string' && Object.hasOwn(PRODUCTS, body.bureau) ? (body.bureau as Bureau) : null;
  if (!bureau) fields.bureau = 'Choose a credit bureau.';

  // The order form asks for the first name and the last name (surname) separately: the bureaus are given exactly
  // these two. A page that was already open before this change sends one full name instead, accepted as before.
  let name: string;
  let firstName: string | null = null;
  let lastName: string | null = null;
  if (body.firstName !== undefined || body.lastName !== undefined) {
    firstName = cleanSpaces(body.firstName);
    lastName = cleanSpaces(body.lastName);
    if (!NAME_PART_RE.test(firstName)) fields.firstName = 'Enter your first name as on your PAN card.';
    if (!NAME_PART_RE.test(lastName)) fields.lastName = 'Enter your last name (surname) as on your PAN card.';
    name = firstName + ' ' + lastName;
  } else {
    name = cleanSpaces(body.name);
    if (!NAME_RE.test(name)) fields.name = 'Enter your full name as on your PAN card.';
    // CRIF needs a first and a last name; checking here stops a paid order that the bureau would reject
    else if ((bureau === 'crif' || bureau === 'both') && name.split(' ').length < 2) fields.name = 'Enter your first and last name as on your PAN card.';
  }

  const pan = typeof body.pan === 'string' ? body.pan.trim().toUpperCase() : '';
  if (!PAN_RE.test(pan)) fields.pan = 'Enter a valid individual PAN, e.g. ABCPE1234F.';

  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  if (!PHONE_RE.test(phone)) fields.phone = 'Enter a valid 10-digit mobile number.';

  // TransUnion needs gender to match the person; CRIF does not.
  const needsGender = bureau === 'transunion' || bureau === 'both';
  const gender = typeof body.gender === 'string' ? body.gender.trim().toLowerCase() : '';
  if (needsGender && gender !== 'male' && gender !== 'female') fields.gender = 'Select your gender.';

  if (body.consent !== true) fields.consent = 'Please give your consent to fetch your credit report.';
  // older pages send no consentFor: they showed only the "my own report" wording, so that is what was agreed to
  if (body.consentFor !== undefined && body.consentFor !== 'self' && body.consentFor !== 'client') fields.consent = 'Choose who this report is for.';
  const consentFor: ConsentFor = body.consentFor === 'client' ? 'client' : 'self';

  // optional discount (older pages send neither): checked against the database later, here only its shape
  const rawCode = typeof body.referralCode === 'string' ? body.referralCode.replace(/[\s-]+/g, '').toUpperCase() : '';
  if (body.referralCode !== undefined && body.referralCode !== null && body.referralCode !== '' && !REFERRAL_CODE_RE.test(rawCode)) fields.referralCode = 'This referral code is not valid. Check it, or remove it to pay the full price.';
  const useWallet = body.useWallet === true;
  if (useWallet && rawCode) fields.referralCode = 'Use either a referral code or your wallet, not both.';

  if (Object.keys(fields).length) throw new HttpError(422, 'invalid_input', 'Please check the highlighted details.', { fields });
  return { bureau: bureau as Bureau, name, firstName, lastName, pan, phone, gender: needsGender ? gender : null, followup: body.followupConsent === true, consentFor, referralCode: rawCode || null, useWallet };
}

// a text value with its spaces tidied (runs of spaces made one, ends trimmed); anything that is not text becomes ''
function cleanSpaces(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
}
