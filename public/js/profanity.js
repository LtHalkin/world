// Profanity filter for usernames, nation names and chat. Shared by server and client.
// Text is lower-cased and common look-alike characters are undone (0→o, 1→i, $→s...)
// before matching. Stems in STEMS are caught anywhere, even inside other words or
// with the letters spaced out. WORDS are short words that are only caught on their
// own, so names like "Essex", "Scunthorpe" or "Peacock" stay allowed.
const STEMS = [
  'fuck', 'fck', 'shit', 'cunt', 'bitch', 'nigg', 'faggot', 'whore', 'slut',
  'porn', 'penis', 'vagina', 'pussy', 'twat', 'wank', 'bollock', 'bastard', 'asshole', 'arsehole',
  'retard', 'hitler', 'nazi', 'dildo', 'jizz', 'kike', 'chink', 'tranny', 'wetback', 'motherf',
  'blowjob', 'handjob', 'boner', 'cumshot', 'hentai', 'molest', 'paedo', 'pedophil', 'cocksuck',
  'kkk', 'killyourself',
];
const WORDS = [
  'ass', 'arse', 'cum', 'sex', 'tit', 'tits', 'cock', 'dick', 'fag', 'fags', 'piss', 'prick', 'coon',
  'spic', 'paki', 'kys', 'rape', 'raped', 'rapist', 'hoe', 'hoes', 'nig', 'boob', 'boobs', 'milf', 'thot',
  'fuk', 'nonce', 'pedo', 'pedos',
];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't' };

function norm(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[0134578@$!|+9]/g, (c) => LEET[c] || c);
}
const squash = (s) => s.replace(/(.)\1+/g, '$1');

export function isProfane(text) {
  const n = norm(text);
  const joined = n.replace(/[^a-z]/g, '').replace(/scunthorpe|penistone|therapist/g, '');
  const sj = squash(joined);
  for (const s of STEMS) if (joined.includes(s) || (squash(s).length >= 4 && sj.includes(squash(s)))) return true;
  const tokens = n.split(/[^a-z]+/).filter(Boolean);
  for (const t of tokens) if (WORDS.includes(t) || WORDS.includes(squash(t))) return true;
  return WORDS.includes(joined) || WORDS.includes(sj);
}

// Chat: replace offending words with asterisks, keep the rest of the message.
export function cleanText(text) {
  if (!isProfane(text)) return text;
  const out = String(text).replace(/\S+/g, (w) => (isProfane(w) ? '*'.repeat(Math.min(8, w.length)) : w));
  return isProfane(out) ? '*'.repeat(Math.min(12, String(text).length)) : out;
}
