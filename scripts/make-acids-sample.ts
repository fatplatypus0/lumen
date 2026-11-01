// Generates a realistic, flowing chemistry chapter (acids & bases) for testing Savant Mode with a real AI.
// Headings sit inside the running text and sections span page breaks, like a real textbook.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'node:fs';

const blocks: ['h' | 'p', string][] = [
  ['h', 'UNIT 3: ACID-BASE EQUILIBRIA'],
  [
    'p',
    'Acids and bases are found everywhere: in the food we eat, in our bodies, in cleaning products and in industry. Vinegar contains acetic acid, citrus fruits contain citric acid, and the stomach produces hydrochloric acid to help digest food. Household ammonia and drain cleaners are common bases. Chemists have proposed several definitions of acids and bases. Each definition is useful in a particular situation, and each newer definition is broader than the one before it.',
  ],
  ['h', '3.1 The Arrhenius Concept of Acids and Bases'],
  [
    'p',
    'In 1884 the Swedish chemist Svante Arrhenius proposed the first modern definitions of acids and bases, based on his work on the conduction of electricity by aqueous solutions. According to Arrhenius, an acid is a substance that dissociates in water to produce hydrogen ions (H+), and a base is a substance that dissociates in water to produce hydroxide ions (OH-).',
  ],
  [
    'p',
    'Hydrochloric acid is a typical Arrhenius acid: HCl(aq) -> H+(aq) + Cl-(aq). Nitric acid, HNO3, and sulfuric acid, H2SO4, behave in the same way. Because the H+ ion is a bare proton, it does not exist on its own in water; it is attached to a water molecule to form the hydronium ion, H3O+. For this reason the ionization of HCl is often written as HCl(aq) + H2O(l) -> H3O+(aq) + Cl-(aq).',
  ],
  [
    'p',
    'Sodium hydroxide is a typical Arrhenius base: NaOH(aq) -> Na+(aq) + OH-(aq). Potassium hydroxide, KOH, and calcium hydroxide, Ca(OH)2, are other examples. Calcium hydroxide releases two hydroxide ions per formula unit.',
  ],
  [
    'p',
    'Strong Arrhenius acids and bases dissociate completely in water, while weak ones dissociate only partially. Acetic acid, CH3COOH, is a weak acid: only a small fraction of its molecules release H+ ions in solution.',
  ],
  [
    'p',
    'When an Arrhenius acid reacts with an Arrhenius base, the H+ ions from the acid combine with the OH- ions from the base to form water. This reaction is called neutralization, and its net ionic equation is H+(aq) + OH-(aq) -> H2O(l). The other product is a salt, made from the cation of the base and the anion of the acid; for example, HCl + NaOH -> NaCl + H2O.',
  ],
  [
    'p',
    'The Arrhenius concept has important limitations. First, it applies only to aqueous solutions, so it cannot describe acid-base reactions in other solvents or in the gas phase. Second, it cannot explain why some substances that contain no hydroxide ion, such as ammonia (NH3) and sodium carbonate (Na2CO3), make solutions basic. Third, it treats H+ as a free ion, although in water the proton is always bonded to water molecules as H3O+.',
  ],
  ['h', '3.2 The Brønsted-Lowry Concept'],
  [
    'p',
    'In 1923 Johannes Brønsted and Thomas Lowry independently proposed a broader definition. A Brønsted-Lowry acid is a proton (H+) donor, and a Brønsted-Lowry base is a proton acceptor. An acid-base reaction is therefore a transfer of a proton from the acid to the base. This definition does not require water.',
  ],
  [
    'p',
    'Ammonia is a Brønsted-Lowry base because it accepts a proton from water: NH3(aq) + H2O(l) <-> NH4+(aq) + OH-(aq). In this reaction water acts as an acid. When HCl dissolves in water, water acts as a base by accepting a proton. A substance such as water that can act as either an acid or a base is called amphiprotic (or amphoteric).',
  ],
  [
    'p',
    'When an acid donates a proton, the species that remains is its conjugate base; when a base accepts a proton, the species formed is its conjugate acid. An acid and its conjugate base, which differ by one proton, form a conjugate acid-base pair. In the reaction of ammonia with water, NH4+/NH3 and H2O/OH- are the two conjugate pairs. The stronger an acid, the weaker its conjugate base, and the stronger a base, the weaker its conjugate acid.',
  ],
  ['h', '3.3 The Lewis Concept'],
  [
    'p',
    'Gilbert N. Lewis proposed the most general definition in 1923. A Lewis acid is an electron-pair acceptor, and a Lewis base is an electron-pair donor. In a Lewis acid-base reaction the base donates a lone pair of electrons to the acid, forming a coordinate covalent bond. The product is called an adduct.',
  ],
  [
    'p',
    'Boron trifluoride, BF3, is a classic Lewis acid because boron has an incomplete octet: BF3 + NH3 -> F3B-NH3. Metal cations such as Al3+ and Fe3+ also act as Lewis acids when they bond to water molecules or other ligands. Every Brønsted-Lowry base is also a Lewis base, because accepting a proton requires a lone pair, but many Lewis acids, such as BF3, contain no hydrogen at all.',
  ],
  ['h', '3.4 Self-Ionization of Water and the pH Scale'],
  [
    'p',
    'Pure water conducts electricity very slightly because a tiny fraction of its molecules transfer protons to one another: H2O(l) + H2O(l) <-> H3O+(aq) + OH-(aq). This is called the self-ionization (autoionization) of water. The equilibrium constant for this reaction is the ion-product constant of water, Kw = [H3O+][OH-]. At 25 degrees C, Kw = 1.0 x 10^-14, so in pure water [H3O+] = [OH-] = 1.0 x 10^-7 M. Kw increases as temperature increases.',
  ],
  [
    'p',
    'Because hydronium concentrations are usually very small, chemists use the pH scale: pH = -log[H3O+]. Similarly, pOH = -log[OH-], and at 25 degrees C, pH + pOH = 14. A solution is neutral when pH = 7, acidic when pH is less than 7, and basic when pH is greater than 7. Each change of one pH unit corresponds to a tenfold change in [H3O+]. For example, a 0.010 M HCl solution has [H3O+] = 0.010 M and pH = 2.00.',
  ],
  ['h', '3.5 Strengths of Acids and Bases: Ka and Kb'],
  [
    'p',
    'For a weak acid HA, the ionization equilibrium is HA(aq) + H2O(l) <-> H3O+(aq) + A-(aq), and the acid ionization constant is Ka = [H3O+][A-]/[HA]. The larger the value of Ka, the stronger the acid. Acetic acid has Ka = 1.8 x 10^-5. Chemists often report pKa = -log Ka; a smaller pKa means a stronger acid.',
  ],
  [
    'p',
    'For a weak base B, the equilibrium is B(aq) + H2O(l) <-> BH+(aq) + OH-(aq), and the base ionization constant is Kb = [BH+][OH-]/[B]. For ammonia, Kb = 1.8 x 10^-5. For any conjugate acid-base pair in water, Ka x Kb = Kw. The percent ionization of a weak acid is ([H3O+] at equilibrium / initial [HA]) x 100, and it increases as the solution is diluted.',
  ],
  ['h', 'Unit Summary'],
  [
    'p',
    'Arrhenius acids produce H+ and bases produce OH- in water. Brønsted-Lowry acids donate protons and bases accept them. Lewis acids accept electron pairs and bases donate them. Water self-ionizes with Kw = 1.0 x 10^-14 at 25 degrees C, and pH = -log[H3O+]. Ka and Kb measure the strengths of weak acids and bases, and Ka x Kb = Kw for a conjugate pair.',
  ],
  ['h', 'Review Exercises'],
  [
    'p',
    '1. Write the dissociation equation of KOH in water. 2. Identify the conjugate acid-base pairs in HNO2 + H2O <-> H3O+ + NO2-. 3. Calculate the pH of 0.0010 M NaOH. 4. Explain why BF3 is a Lewis acid but not a Brønsted-Lowry acid.',
  ],
];

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.TimesRoman);
const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
const W = 470,
  X = 62,
  TOP = 770,
  BOTTOM = 70;
function wrap(text: string, f: typeof font, size: number) {
  const words = text.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (f.widthOfTextAtSize(t, size) > W) {
      lines.push(cur);
      cur = w;
    } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}
let page = doc.addPage([595, 842]);
let y = TOP;
let n = 1;
const foot = () => page.drawText(`Chemistry Grade 11 - Page ${n}`, { x: 240, y: 36, size: 9, font, color: rgb(0.45, 0.45, 0.45) });
const newPage = () => {
  foot();
  page = doc.addPage([595, 842]);
  y = TOP;
  n++;
};
for (const [k, text] of blocks) {
  const size = k === 'h' ? 14 : 11.5;
  const f = k === 'h' ? bold : font;
  const lh = k === 'h' ? 20 : 15.5;
  if (k === 'h') {
    if (y < BOTTOM + 90) newPage();
    y -= 8;
  }
  for (const line of wrap(text, f, size)) {
    if (y < BOTTOM) newPage();
    page.drawText(line, { x: X, y, size, font: f });
    y -= lh;
  }
  y -= k === 'h' ? 4 : 9;
}
foot();
fs.writeFileSync(process.argv[2] ?? 'acids.pdf', await doc.save());
console.log('wrote', process.argv[2] ?? 'acids.pdf', n, 'pages');
