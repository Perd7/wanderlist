// Turns Google reviews into a short "what to look out for": the dishes and drinks
// reviewers mention most, plus a couple of short quotes. No AI, so it's free.

const FOODS = `
bobotie|bunny chow|boerewors|biltong|malva pudding|potjiekos|sosaties|bredie|koeksisters|koeksister|melktert|milk tart|vetkoek|pap|chakalaka|
peri-peri chicken|peri peri chicken|chicken livers|trinchado|calamari|kingklip|line fish|linefish|snoek|hake|yellowtail|cape salmon|
ostrich|springbok|kudu|venison|lamb shank|lamb chops|lamb rack|rack of lamb|oxtail|pork belly|pork ribs|ribs|rump|sirloin|fillet|filet|ribeye|rib eye|t-bone|wagyu|tomahawk|
burger|burgers|cheeseburger|smash burger|pizza|pizzas|margherita|pasta|carbonara|lasagne|lasagna|gnocchi|risotto|ravioli|tagliatelle|linguine|spaghetti|
sushi|sashimi|nigiri|salmon roses|california roll|maki|ramen|dumplings|dim sum|bao|pad thai|green curry|red curry|curry|butter chicken|tikka masala|biryani|naan|samosas|
tacos|nachos|quesadilla|burrito|ceviche|empanadas|
garlic prawns|prawns|prawn|shrimp|tempura|mussels|oysters|crayfish|lobster|crab|tuna tartare|tuna|salmon|fish and chips|fish tacos|seafood platter|
steak|chicken wings|wings|fried chicken|roast chicken|duck|pork|lamb|beef|short rib|
eggs benedict|eggs royale|shakshuka|pancakes|waffles|french toast|croissant|croissants|avocado toast|bagel|
flat white|cappuccino|latte|hot chocolate|milkshake|milkshakes|smoothie|cocktails|cocktail|margarita|mojito|espresso martini|gin and tonic|
cheesecake|tiramisu|creme brulee|crème brûlée|chocolate fondant|fondant|brownie|ice cream|gelato|sorbet|pavlova|apple crumble|carrot cake|cake|scones|churros|panna cotta|
platter|cheese board|charcuterie|tapas|mezze|hummus|falafel|halloumi|burrata|bruschetta|soup|caesar salad|salad|truffle fries|fries|onion rings|mac and cheese|
sourdough|focaccia|poke bowl|tasting menu|set menu|bread
`.split('|').map(s => s.trim()).filter(Boolean);

// Words that are too general to be useful on their own.
const GENERAL = new Set(['pork', 'lamb', 'beef', 'salad', 'soup', 'cake', 'bread', 'cocktails', 'cocktail', 'pasta', 'curry', 'salmon', 'tuna', 'platter', 'steak']);

// Things reviewers praise that aren't food.
const NOT_FOOD = /\b(service|staff|waiter|waitress|server|manager|owner|team|host|hostess|ambiance|ambience|atmosphere|vibe|vibes|decor|music|view|views|place|restaurant|location|setting|interior|garden|experience|food|meal|dinner|lunch|breakfast|brunch|evening|night|prices?|value|portions?|menu|wine list|selection|everything|all|it|this|that|they|we|i|you|he|she|booking|reservation|parking|toilets?|bathrooms?|chef|kitchen|spot|area|terrace|room|table|seating|drinks?|dishes|dish|options?)\b/;

const PRAISE = '(?:so |really |absolutely |just |truly |very |simply )?(?:amazing|delicious|outstanding|excellent|incredible|fantastic|superb|divine|perfect|perfection|exceptional|phenomenal|great|lovely|wonderful|tasty|to die for|the best|a must|a highlight|the highlight|the perfect [a-z ]+|out of this world|spot on|cooked to perfection)';
const PATTERNS = [
  new RegExp(`\\b(?:the|their|our|my|his|her)\\s+([a-z][a-z' -]{2,32}?)\\s+(?:was|were|is|are)\\s+${PRAISE}`, 'g'),
  new RegExp('\\b(?:recommend(?:ed)?|try|order(?:ed)?|loved|love|get)\\s+(?:the\\s+|their\\s+)?([a-z][a-z\' -]{2,32}?)(?=[.,!;)]|\\s+(?:and|if|for|as|it|to|which|with|but)\\b|$)', 'g'),
];

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FOOD_RE = FOODS.map(f => ({ f, re: new RegExp(`(^|[^a-z])${escapeRe(f)}(?=$|[^a-z])`) }));

function cleanPhrase(p) {
  return p.toLowerCase()
    .replace(/^(?:the|their|our|my|a|an|some|fresh|famous|signature|house|homemade|amazing|delicious)\s+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sentences(text) {
  return text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
}

export function reviewTips(reviews = []) {
  // Only happy reviewers (4 or 5 stars) count as recommendations.
  const texts = reviews
    .filter(r => r.rating == null || r.rating >= 4)
    .map(r => (r.text && r.text.text) || (r.originalText && r.originalText.text) || '')
    .filter(Boolean);
  if (!texts.length) return { items: [], quotes: [] };

  const score = new Map();   // item -> number of reviews mentioning it
  const firstSeen = new Map();
  let order = 0;
  const add = (item, weight = 1) => {
    if (!item || item.length < 3 || NOT_FOOD.test(item)) return;
    score.set(item, (score.get(item) || 0) + weight);
    if (!firstSeen.has(item)) firstSeen.set(item, order++);
  };

  texts.forEach(raw => {
    const t = raw.toLowerCase().replace(/[’`]/g, "'");
    const found = new Set();
    // Dishes and drinks from the word list (longest first, so "garlic prawns" beats "prawns").
    [...FOOD_RE].sort((a, b) => b.f.length - a.f.length).forEach(({ f, re }) => {
      if (re.test(t) && ![...found].some(x => x.includes(f))) found.add(f);
    });
    // Praised things not in the word list, e.g. "the coconut ice cream was the perfect finishing touch".
    PATTERNS.forEach(p => {
      p.lastIndex = 0;
      let m;
      while ((m = p.exec(t))) {
        const phrase = cleanPhrase(m[1]);
        if (phrase.split(' ').length <= 4 && FOOD_RE.some(({ re }) => re.test(phrase))) found.add(phrase);
      }
    });
    found.forEach(f => add(f, GENERAL.has(f) ? 0.5 : 1));
  });

  const ranked = [...score.entries()]
    .filter(([, s]) => s >= 1)
    .sort((a, b) => b[1] - a[1] || firstSeen.get(a[0]) - firstSeen.get(b[0]))
    .map(([item]) => item);
  const items = [];
  for (const it of ranked) {
    if (items.some(x => x.includes(it) || it.includes(x))) continue;
    items.push(it);
    if (items.length === 4) break;
  }

  // Up to two short quotes that praise one of the top items.
  const praise = /(delicious|amazing|outstanding|excellent|incredible|fantastic|superb|divine|perfect|best|recommend|must|loved|highlight|to die for)/i;
  const quotes = [];
  for (const raw of texts) {
    for (const s of sentences(raw)) {
      const low = s.toLowerCase();
      if (s.length < 20 || s.length > 160 || !praise.test(s)) continue;
      if (!items.some(it => low.includes(it))) continue;
      if (!quotes.includes(s)) quotes.push(s);
      break;
    }
    if (quotes.length === 2) break;
  }
  return { items, quotes };
}

function listText(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// The text saved on the place, e.g.
// "Google reviews recommend: the ostrich, garlic prawns and filet.\n“The filet was outstanding.”"
export function formatTips({ items, quotes }) {
  if (!items.length) return '';
  const lines = [`Google reviews recommend: ${listText(items)}.`];
  quotes.forEach(q => lines.push(`“${q.replace(/^["“]|["”]$/g, '')}”`));
  return lines.join('\n');
}
